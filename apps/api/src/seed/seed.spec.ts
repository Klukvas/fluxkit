import {
  expectSeedSplitOptions,
  expectSeedSplitFlagsPreserved,
} from "../test/seed-listing-checks.js";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  INTERNAL_SUPPLIER_MARKER,
  testCatalogSeed as catalogSeed,
  type SeedCategory,
  type SeedProduct,
  type SeedVariantCommerce,
} from "@fluxkit/seeds";
import type { Page } from "../common/pagination.js";
import { ProblemException } from "../common/problem.js";
import { startApp, type RunningApp } from "../test/app.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { http } from "../test/http.js";
import { ensureMigrated } from "../test/migrate.js";
import { removeSeedRows as removeSeedRowsOf } from "../test/seed-rows.js";
import { testShippingProviders } from "../test/test-shipping-provider.js";
import { filesUnder, TEST_MEDIA_BASE_URL } from "../test/media-app.js";
import type { ProductDetailResponse } from "../catalog/admin/products/products.schemas.js";
import type { InventoryResponse, MovementResponse } from "../inventory/admin/inventory.schemas.js";
import type {
  StoreConfig,
  StoreCategoryNode,
  StoreProductDetail,
  StoreProductListItem,
} from "../catalog/store/store.schemas.js";
import { DEFAULT_SEED_ASSETS_DIR, SEED_ENTITY_KINDS, type SeedSummary } from "./catalog-seeder.js";
import {
  ALLOW_PRODUCTION_FLAG,
  assertSeedAllowed,
  formatSummary,
  runSeedCommand,
} from "./seed-command.js";

/** This spec seeds the TEST FIXTURE dataset (`pnpm seed:test`); the coffee demo has its own spec (`seed-coffee.spec.ts`). */
const TEST_DATASET = ["--dataset", "test"] as const;

const {
  attributes,
  options,
  productTypes,
  brands,
  categories,
  products,
  shippingMethods,
  synonymGroups,
  banners,
} = catalogSeed;

/** Every picture of the demo banners: the default one and each own locale picture, one upload each. */
const bannerFiles = banners.flatMap((item) => [
  item.image,
  ...(item.localeImages ?? []).map((image) => image.file),
]);

/** Every term of the demo synonym groups: a group holding one of them is a demo group (the runner's own test). */
const demoSynonymTerms = synonymGroups.flatMap((group) => [...group.terms]);

/**
 * Search switched on for the seed only: the search module mounts and the catalog writes mark the queue, but nothing calls
 * the engine (no call at startup, and the seed asks the engine nothing), so an invented address and key are enough.
 */
const SEARCH_ON = {
  SEARCH_ENABLED: "true",
  MEILI_URL: "http://127.0.0.1:9",
  MEILI_API_KEY: "seed-spec-invented-key-0123456789",
  MEILI_INDEX_PREFIX: "seedspec_",
};

/** The demo methods without a provider: the spec's runs load no provider unless they mount the test carrier. */
const methodsWithoutProvider = shippingMethods.filter((method) => method.providerCode === null);

function allCategories(tree: readonly SeedCategory[]): SeedCategory[] {
  return tree.flatMap((node) => [node, ...allCategories(node.children ?? [])]);
}

/** The default LOW_STOCK_THRESHOLD of @fluxkit/config; the test app runs with the default pricing config. */
const LOW_STOCK_THRESHOLD = 5;

type Availability = "in_stock" | "low_stock" | "out_of_stock";

interface PairLike {
  optionCode: string;
  valueCode: string;
}

/** Identifies a variant by its option values, for the seed data and for API responses alike. */
function variantKey(optionValues: Readonly<Record<string, string>>): string {
  return Object.entries(optionValues)
    .map(([optionCode, valueCode]) => `${optionCode}=${valueCode}`)
    .sort()
    .join(";");
}

function keyOfPairs(pairs: readonly PairLike[]): string {
  return variantKey(Object.fromEntries(pairs.map((pair) => [pair.optionCode, pair.valueCode])));
}

function commerceOf(product: SeedProduct, key: string): SeedVariantCommerce {
  const found = product.variants.find((candidate) => variantKey(candidate.optionValues) === key);
  if (found === undefined) {
    throw new Error(`The seed data of ${product.slug} has no variant ${key}.`);
  }
  return found;
}

/** What the store must say about a variant of the seed data (the stock rules of core applied to the seed numbers). */
function expectedAvailability(commerce: SeedVariantCommerce): Availability {
  if (commerce.stock === undefined || commerce.allowBackorder === true) {
    return "in_stock";
  }
  if (commerce.stock === 0) {
    return "out_of_stock";
  }
  return commerce.stock <= LOW_STOCK_THRESHOLD ? "low_stock" : "in_stock";
}

function bestAvailability(states: readonly Availability[]): Availability {
  if (states.includes("in_stock")) {
    return "in_stock";
  }
  return states.includes("low_stock") ? "low_stock" : "out_of_stock";
}

function stockedVariantCount(): number {
  return products.reduce(
    (sum, product) => sum + product.variants.filter((commerce) => (commerce.stock ?? 0) > 0).length,
    0,
  );
}

function expectedCounts(): Record<(typeof SEED_ENTITY_KINDS)[number], number> {
  return {
    attributes: attributes.length,
    options: options.length,
    productTypes: productTypes.length,
    brands: brands.length,
    categories: allCategories(categories).length,
    products: products.length,
    shippingMethods: methodsWithoutProvider.length,
    banners: banners.length,
  };
}

/** Every media entry of the demo products: one upload each. */
const mediaCount = products.reduce((sum, product) => sum + product.media.length, 0);
/** Everything the seed uploads: the product images and the banner pictures. */
const uploadCount = mediaCount + bannerFiles.length;

/** The storage key at the end of an uploaded image's URL (`<base>/<32 hex>.<ext>`), or `undefined`. */
function keyOf(url: string): string | undefined {
  const prefix = `${TEST_MEDIA_BASE_URL}/`;
  if (!url.startsWith(prefix)) {
    return undefined;
  }
  const key = url.slice(prefix.length);
  return /^[0-9a-f]{32}\.(jpg|png|webp)$/.test(key) ? key : undefined;
}

describe("catalog seed (real app, real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  // The local media driver in a fresh temp directory (set in beforeAll): the seed uploads its images there.
  const env: Record<string, string> = {
    DATABASE_URL: requireTestDatabaseUrl(),
    MEDIA_STORAGE_DRIVER: "local",
    MEDIA_PUBLIC_BASE_URL: TEST_MEDIA_BASE_URL,
  };
  let mediaDir: string;
  let running: RunningApp;
  let firstRun: SeedSummary;

  /** Row counts of every table in the public schema, so a second run proves "no new rows anywhere". */
  async function tableCounts(): Promise<Record<string, number>> {
    const tables = await pool.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' order by tablename",
    );
    const counts: Record<string, number> = {};
    for (const { tablename } of tables.rows) {
      const result = await pool.query<{ count: number }>(
        `select count(*)::int as count from "${tablename.replaceAll('"', '""')}"`,
      );
      counts[tablename] = result.rows[0]?.count ?? -1;
    }
    return counts;
  }

  /** Rows of a per-variant table that belong to the demo products. */
  async function seedRowCount(
    table: "price" | "inventory_level" | "stock_movement",
  ): Promise<number> {
    const result = await pool.query<{ count: number }>(
      `select count(*)::int as count from ${table}
        where variant_id in (select v.id from variant v join product p on p.id = v.product_id where p.slug = any($1))`,
      [products.map((product) => product.slug)],
    );
    return result.rows[0]?.count ?? -1;
  }

  /** Removes only what the seed creates (`test/seed-rows.ts`). */
  const removeSeedRows = (): Promise<void> => removeSeedRowsOf(pool);

  async function demoSynonymRows(): Promise<{ locale: string; terms: string[] }[]> {
    const result = await pool.query<{ locale: string; terms: string[] }>(
      "select locale, terms from search_synonym_group where terms && $1::text[] order by locale, created_at, id",
      [demoSynonymTerms],
    );
    return result.rows;
  }

  /** The demo products' media rows: url and the upload row it names (left join: `null` for a foreign URL). */
  async function demoMediaRows(): Promise<
    {
      url: string;
      storage_key: string | null;
      first_attached_at: Date | null;
      created_by: string | null;
      content_type: string | null;
    }[]
  > {
    const result = await pool.query(
      `select m.url, u.storage_key, u.first_attached_at, u.created_by, u.content_type
         from media m join product p on p.id = m.product_id
         left join media_upload u on m.url = $2 || '/' || u.storage_key
        where p.slug = any($1)`,
      [products.map((product) => product.slug), TEST_MEDIA_BASE_URL],
    );
    return result.rows;
  }

  beforeAll(async () => {
    await ensureMigrated();
    mediaDir = await mkdtemp(join(tmpdir(), "fluxkit-seed-spec-"));
    env["MEDIA_DIR"] = mediaDir;
    // A crashed earlier run must not leave rows that make the "created" counts lie.
    await removeSeedRows();
    firstRun = await runSeedCommand(TEST_DATASET, env);
    running = await startApp({
      mediaStorageDriver: "local",
      mediaDir,
      mediaPublicBaseUrl: TEST_MEDIA_BASE_URL,
    });
  });

  afterAll(async () => {
    await running?.app.close();
    await removeSeedRows();
    await pool.end();
    if (mediaDir !== undefined) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  it("every image file the demo seed names exists in seeds/assets", () => {
    for (const product of products) {
      for (const item of product.media) {
        expect(existsSync(join(DEFAULT_SEED_ASSETS_DIR, item.file)), item.file).toBe(true);
      }
    }
    for (const file of bannerFiles) {
      expect(existsSync(join(DEFAULT_SEED_ASSETS_DIR, file)), file).toBe(true);
    }
  });

  it("uploads every demo image through the media service and attaches it to its product", async () => {
    expect(firstRun.images).toEqual({
      uploadsEnabled: true,
      uploaded: uploadCount,
      existingWithoutImages: [],
    });
    expect(formatSummary(firstRun)).toContain(
      `images        uploaded ${String(uploadCount).padStart(3)}`,
    );
    const rows = await demoMediaRows();
    expect(rows).toHaveLength(mediaCount);
    for (const row of rows) {
      // Our own prefix and a key the service chose (random, re-encoded WebP), never the seed's file name.
      expect(keyOf(row.url), row.url).toBe(row.storage_key);
      expect(row.content_type).toBe("image/webp");
      // Marked like a save of PUT /admin/products/{id}/media; a system upload has no admin.
      expect(row.first_attached_at).not.toBeNull();
      expect(row.created_by).toBeNull();
    }
    expect(new Set(rows.map((row) => row.storage_key)).size).toBe(mediaCount);
    // The banner pictures are files of the same directory.
    expect(await filesUnder(mediaDir)).toHaveLength(uploadCount);
    // The read route serves them.
    const [first] = rows;
    const served = await fetch(`${running.baseUrl}/media/${first?.storage_key ?? ""}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    // The colour ties of the seed survive (the T-shirt has gallery and colour images).
    const tShirt = await http<StoreProductDetail>(
      running.baseUrl,
      "GET",
      "/store/products/demo-t-shirt",
    );
    expect(tShirt.body.media).toHaveLength(3);
    expect(tShirt.body.media.filter((item) => item.optionValueId !== null)).toHaveLength(2);
  });

  it("creates the whole demo catalog on an empty database", () => {
    const expected = expectedCounts();
    expect(firstRun.created).toEqual(expected);
    expect(firstRun.existing).toEqual({
      attributes: 0,
      options: 0,
      productTypes: 0,
      brands: 0,
      categories: 0,
      products: 0,
      shippingMethods: 0,
      banners: 0,
    });
    // The pickup point demo method needs the test-only fake provider, which this run does not load.
    expect(firstRun.skippedShippingMethods).toEqual(["demo_pickup_point"]);
    expect(formatSummary(firstRun)).toContain("skipped (provider not loaded");
    // 3 + 8 + 4 clothing variants, one default variant for each of the 6 products without options.
    expect(firstRun.variantsCreated).toBe(9 + 8 + 4 + 6);
    expect(formatSummary(firstRun)).toContain("products      created   9");
  });

  it("writes no synonym group with search off (no DB side effect of search) and says why", async () => {
    expect(firstRun.synonymGroups).toEqual({
      searchEnabled: false,
      created: 0,
      existing: 0,
      skippedLocales: [],
    });
    expect(formatSummary(firstRun)).toContain(
      "synonym groups not written: search is off (SEARCH_ENABLED)",
    );
    expect(await demoSynonymRows()).toEqual([]);
  });

  it("writes one price per variant in the shop currency, and a level and a journal row per stocked variant", async () => {
    const variantCount = products.reduce((sum, product) => sum + product.variants.length, 0);
    const prices = await pool.query<{ currency: string; count: number }>(
      `select currency, count(*)::int as count from price
        where variant_id in (select v.id from variant v join product p on p.id = v.product_id where p.slug = any($1))
        group by currency`,
      [products.map((product) => product.slug)],
    );
    expect(prices.rows).toEqual([{ currency: "UAH", count: variantCount }]);
    expect(await seedRowCount("inventory_level")).toBe(stockedVariantCount());
    expect(await seedRowCount("stock_movement")).toBe(stockedVariantCount());
  });

  describe("store API", () => {
    it("returns the demo category tree in uk and en", async () => {
      for (const locale of ["uk", "en"] as const) {
        const result = await http<{ items: StoreCategoryNode[] }>(
          running.baseUrl,
          "GET",
          `/store/categories?locale=${locale}`,
        );
        expect(result.status).toBe(200);
        for (const root of categories) {
          const node = result.body.items.find((candidate) => candidate.slug === root.slug);
          expect(node?.name, root.slug).toBe(root.name[locale]);
          expect(node?.children.map((child) => child.slug)).toEqual(
            (root.children ?? []).map((child) => child.slug),
          );
          expect(node?.children.map((child) => child.name)).toEqual(
            (root.children ?? []).map((child) => child.name[locale]),
          );
        }
      }
    });

    it("lists exactly the demo products in uk and en", async () => {
      for (const locale of ["uk", "en"] as const) {
        const result = await http<Page<StoreProductListItem>>(
          running.baseUrl,
          "GET",
          `/store/products?brand=${brands[0]?.slug}&limit=100&locale=${locale}`,
        );
        expect(result.status).toBe(200);
        expect(result.body.total).toBe(products.length);
        expect(result.body.items.map((item) => item.title).sort()).toEqual(
          products.map((product) => product.title[locale]).sort(),
        );
        expect(
          result.body.items.every((item) => item.brand?.name === brands[0]?.name[locale]),
        ).toBe(true);
        expect(result.body.items.every((item) => keyOf(item.image?.url ?? "") !== undefined)).toBe(
          true,
        );
      }
    });

    it("counts products per top-level category including descendants, and paginates", async () => {
      const perCategory: Record<string, number> = {
        "demo-clothing": 3,
        "demo-tools": 4,
        "demo-digital-goods": 2,
      };
      for (const [slug, total] of Object.entries(perCategory)) {
        const result = await http<Page<StoreProductListItem>>(
          running.baseUrl,
          "GET",
          `/store/products?category=${slug}`,
        );
        expect(result.body.total, slug).toBe(total);
        expect(result.body.items, slug).toHaveLength(total);
      }
      const firstPage = await http<Page<StoreProductListItem>>(
        running.baseUrl,
        "GET",
        `/store/products?brand=${brands[0]?.slug}&limit=3&offset=0`,
      );
      const lastPage = await http<Page<StoreProductListItem>>(
        running.baseUrl,
        "GET",
        `/store/products?brand=${brands[0]?.slug}&limit=3&offset=6`,
      );
      expect(firstPage.body.items).toHaveLength(3);
      expect(lastPage.body.items).toHaveLength(products.length - 6);
    });

    it("gives a clothing product its option values and one variant per color and size", async () => {
      const result = await http<StoreProductDetail>(
        running.baseUrl,
        "GET",
        "/store/products/demo-t-shirt?locale=en",
      );
      expect(result.status).toBe(200);
      const detail = result.body;
      expect(detail.title).toBe("Demo T-shirt");
      expect(detail.options.map((entry) => [entry.code, entry.values.map((v) => v.code)])).toEqual([
        ["color", ["black", "white", "red"]],
        ["size", ["s", "m", "l"]],
      ]);
      expect(detail.variants).toHaveLength(3 * 3);
      const combinations = detail.variants.map((variant) =>
        variant.optionValues
          .map((pair) => `${pair.optionCode}=${pair.valueCode}`)
          .sort()
          .join(";"),
      );
      expect(new Set(combinations).size).toBe(9);
      expect(detail.attributes["material"]).toEqual({ code: "cotton", label: "Cotton" });
      expect(detail.media.some((item) => item.optionValueId !== null)).toBe(true);

      const hoodie = await http<StoreProductDetail>(
        running.baseUrl,
        "GET",
        "/store/products/demo-hoodie",
      );
      expect(hoodie.body.variants).toHaveLength(2 * 4);
    });

    it("gives a hand tool exactly one default variant and its typed attributes", async () => {
      const result = await http<StoreProductDetail>(
        running.baseUrl,
        "GET",
        "/store/products/demo-hammer?locale=uk",
      );
      expect(result.status).toBe(200);
      expect(result.body.options).toEqual([]);
      expect(result.body.variants).toHaveLength(1);
      expect(result.body.variants[0]?.optionValues).toEqual([]);
      expect(result.body.attributes["length"]).toEqual({ value: 330, unit: "mm" });
      expect(result.body.attributes["head_type"]).toEqual({ code: "claw", label: "Цвяходер" });
    });

    it("never returns the internal demo attribute, in any product, locale or list", async () => {
      const bodies: string[] = [];
      for (const locale of ["uk", "en"] as const) {
        const list = await http(
          running.baseUrl,
          "GET",
          `/store/products?brand=${brands[0]?.slug}&limit=100&locale=${locale}`,
        );
        bodies.push(JSON.stringify(list.body));
        for (const product of products) {
          const detail = await http(
            running.baseUrl,
            "GET",
            `/store/products/${product.slug}?locale=${locale}`,
          );
          expect(detail.status, product.slug).toBe(200);
          bodies.push(JSON.stringify(detail.body));
        }
      }
      const storedInternal = await pool.query(
        "select count(*)::int as count from product where attributes::text like $1",
        [`%${INTERNAL_SUPPLIER_MARKER}%`],
      );
      // The value really is stored, so its absence from the responses is the rule at work.
      expect(storedInternal.rows[0]?.count).toBe(3);
      for (const body of bodies) {
        expect(body).not.toContain(INTERNAL_SUPPLIER_MARKER);
        expect(body).not.toContain("supplier_reference");
      }
    });

    it("shows the seeded prices, compare-at prices and order limits on every variant, in the shop currency", async () => {
      for (const product of products) {
        const detail = await http<StoreProductDetail>(
          running.baseUrl,
          "GET",
          `/store/products/${product.slug}`,
        );
        expect(detail.status, product.slug).toBe(200);
        expect(detail.body.variants, product.slug).toHaveLength(product.variants.length);
        for (const variant of detail.body.variants) {
          const key = keyOfPairs(variant.optionValues);
          const commerce = commerceOf(product, key);
          expect(variant.price, `${product.slug} ${key}`).toEqual({
            amount: commerce.amount,
            currency: "UAH",
            compareAtAmount: commerce.compareAtAmount ?? null,
          });
          expect(variant.maxOrderQuantity, `${product.slug} ${key}`).toBe(
            commerce.maxOrderQuantity ?? null,
          );
        }
      }
      // The data really holds a limit, so the check above is not only about nulls (ADR 0072).
      expect(products.some((product) => product.variants.some((v) => v.maxOrderQuantity))).toBe(
        true,
      );
    });

    it("shows each availability state of the seed data per variant, per product and in the list", async () => {
      const seen = new Set<Availability>();
      const list = await http<Page<StoreProductListItem>>(
        running.baseUrl,
        "GET",
        `/store/products?brand=${brands[0]?.slug}&limit=100&locale=en`,
      );
      for (const product of products) {
        const detail = await http<StoreProductDetail>(
          running.baseUrl,
          "GET",
          `/store/products/${product.slug}`,
        );
        const states: Availability[] = [];
        for (const variant of detail.body.variants) {
          const key = keyOfPairs(variant.optionValues);
          const expected = expectedAvailability(commerceOf(product, key));
          expect(variant.availability, `${product.slug} ${key}`).toBe(expected);
          states.push(expected);
          seen.add(expected);
        }
        expect(detail.body.availability, product.slug).toBe(bestAvailability(states));
        const item = list.body.items.find((candidate) => candidate.title === product.title.en);
        expect(item?.availability, product.slug).toBe(bestAvailability(states));
        const amounts = product.variants.map((commerce) => commerce.amount);
        expect(item?.price, product.slug).toEqual({
          from: Math.min(...amounts),
          to: Math.max(...amounts),
          currency: "UAH",
        });
      }
      expect([...seen].sort()).toEqual(["in_stock", "low_stock", "out_of_stock"]);
    });

    it("shows the backorder variant and the untracked digital products as in stock", async () => {
      const backorder = products.flatMap((product) =>
        product.variants
          .filter((commerce) => commerce.allowBackorder === true)
          .map((commerce) => ({ product, commerce })),
      );
      expect(backorder.length).toBeGreaterThan(0);
      for (const { product, commerce } of backorder) {
        expect(commerce.stock).toBe(0);
        const detail = await http<StoreProductDetail>(
          running.baseUrl,
          "GET",
          `/store/products/${product.slug}`,
        );
        const variant = detail.body.variants.find(
          (candidate) => keyOfPairs(candidate.optionValues) === variantKey(commerce.optionValues),
        );
        expect(variant?.availability).toBe("in_stock");
      }
      const digital = products.filter((product) => product.productTypeCode === "digital_product");
      expect(digital.length).toBeGreaterThan(0);
      for (const product of digital) {
        const detail = await http<StoreProductDetail>(
          running.baseUrl,
          "GET",
          `/store/products/${product.slug}`,
        );
        expect(detail.body.availability, product.slug).toBe("in_stock");
        expect(detail.body.variants.map((variant) => variant.availability)).toEqual(["in_stock"]);
      }
      const tracked = await pool.query<{ track_inventory: boolean; levels: number }>(
        `select v.track_inventory, (select count(*)::int from inventory_level l where l.variant_id = v.id) as levels
           from variant v join product p on p.id = v.product_id where p.slug = any($1)`,
        [digital.map((product) => product.slug)],
      );
      expect(tracked.rows).toHaveLength(digital.length);
      expect(tracked.rows.every((row) => !row.track_inventory && row.levels === 0)).toBe(true);
    });

    it("serves the store settings", async () => {
      const config = await http<StoreConfig>(running.baseUrl, "GET", "/store/config");
      expect(config.status).toBe(200);
      expect(config.body.currency).toBe("UAH");
    });

    it("never shows a stock quantity to the public", async () => {
      for (const product of products) {
        const detail = await http(running.baseUrl, "GET", `/store/products/${product.slug}`);
        expect(JSON.stringify(detail.body), product.slug).not.toMatch(
          /onHand|on_hand|reserved|quantity|"stock"/,
        );
      }
    });
  });

  describe("admin inventory (read through the real admin routes)", () => {
    async function adminIds(
      product: SeedProduct,
      commerce: SeedVariantCommerce,
    ): Promise<{ productId: string; variantId: string }> {
      const row = await pool.query<{ id: string }>("select id from product where slug = $1", [
        product.slug,
      ]);
      const productId = row.rows[0]?.id;
      if (productId === undefined) {
        throw new Error(`Product ${product.slug} was not seeded.`);
      }
      const detail = await http<ProductDetailResponse>(
        running.baseUrl,
        "GET",
        `/admin/products/${productId}`,
      );
      const variant = detail.body.variants.find(
        (candidate) => keyOfPairs(candidate.optionValues) === variantKey(commerce.optionValues),
      );
      if (variant === undefined) {
        throw new Error(
          `Variant ${variantKey(commerce.optionValues)} of ${product.slug} is missing.`,
        );
      }
      return { productId, variantId: variant.id };
    }

    it("shows the seeded level, a receipt in the journal without an actor, and the flags", async () => {
      for (const product of products) {
        for (const commerce of product.variants) {
          const where = `${product.slug} ${variantKey(commerce.optionValues)}`;
          const { productId, variantId } = await adminIds(product, commerce);
          const base = `/admin/products/${productId}/variants/${variantId}/inventory`;
          const inventory = await http<InventoryResponse>(running.baseUrl, "GET", base);
          const movements = await http<Page<MovementResponse>>(
            running.baseUrl,
            "GET",
            `${base}/movements`,
          );
          expect(inventory.status, where).toBe(200);
          expect(inventory.body.trackInventory, where).toBe(commerce.stock !== undefined);
          expect(inventory.body.allowBackorder, where).toBe(commerce.allowBackorder === true);
          if ((commerce.stock ?? 0) > 0) {
            expect(inventory.body.levels, where).toHaveLength(1);
            expect(inventory.body.levels[0], where).toMatchObject({
              locationCode: "main",
              onHand: commerce.stock,
              reserved: 0,
              available: commerce.stock,
            });
            expect(movements.body.items, where).toHaveLength(1);
            expect(movements.body.items[0], where).toMatchObject({
              kind: "receipt",
              delta: commerce.stock,
              onHandAfter: commerce.stock,
              reason: "Demo seed",
              actorId: null,
            });
          } else {
            expect(inventory.body.levels, where).toEqual([]);
            expect(movements.body.items, where).toEqual([]);
          }
        }
      }
    });
  });

  describe("demo home banners (ADR 0046, plan 2026-11-05-admin-home-banners.md PR 3)", () => {
    const ids = banners.map((item) => item.id);

    /** The seed's uploads a demo banner names: the default picture and its own locale pictures. */
    async function bannerUploads(bannerIds: readonly string[]) {
      const result = await pool.query<{
        banner_id: string;
        locale: string | null;
        first_attached_at: Date | null;
        created_by: string | null;
        content_type: string;
        width: number;
      }>(
        `select b.id as banner_id, null as locale, u.first_attached_at, u.created_by, u.content_type, u.width
           from banner b join media_upload u on u.id = b.image_upload_id where b.id = any($1::uuid[])
         union all
         select i.banner_id, i.locale, u.first_attached_at, u.created_by, u.content_type, u.width
           from banner_image i join media_upload u on u.id = i.image_upload_id where i.banner_id = any($1::uuid[])`,
        [bannerIds],
      );
      return result.rows;
    }

    it("creates the three demo banners active, with their fixed ids, in order, without a window", async () => {
      const rows = await pool.query<{
        id: string;
        layout: string;
        tone: string;
        link: string;
        is_active: boolean;
        starts_at: Date | null;
        ends_at: Date | null;
        title: Record<string, string> | null;
      }>(
        "select id, layout, tone, link, is_active, starts_at, ends_at, title from banner where id = any($1::uuid[]) order by position, id",
        [ids],
      );
      expect(rows.rows.map((row) => row.id)).toEqual(ids);
      expect(rows.rows.map((row) => [row.layout, row.tone, row.link])).toEqual(
        banners.map((item) => [item.layout, item.tone, item.link]),
      );
      expect(
        rows.rows.every((row) => row.is_active && row.starts_at === null && row.ends_at === null),
      ).toBe(true);
      // The image layout stores no title (the API's rule).
      expect(rows.rows[2]?.title).toBeNull();
    });

    it("uploads every banner picture through the media service and marks it attached (job 7 never deletes it)", async () => {
      const uploads = await bannerUploads(ids);
      expect(uploads).toHaveLength(bannerFiles.length);
      for (const upload of uploads) {
        expect(upload.first_attached_at).not.toBeNull();
        expect(upload.created_by).toBeNull();
        expect(upload.content_type).toBe("image/webp");
        expect(upload.width).toBe(1280);
      }
      expect(
        uploads.filter((upload) => upload.locale !== null).map((upload) => upload.locale),
      ).toEqual(["en"]);
    });

    it("serves them on GET /store/banners in uk and en: texts per locale, the own en picture, the default for uk", async () => {
      type Item = {
        id: string;
        layout: string;
        title: string | null;
        text: string | null;
        href: string;
        image: { url: string; width: number; height: number; alt: string | null };
      };
      const uk = await http<{ items: Item[] }>(running.baseUrl, "GET", "/store/banners?locale=uk");
      const en = await http<{ items: Item[] }>(running.baseUrl, "GET", "/store/banners?locale=en");
      expect(uk.status).toBe(200);
      expect(en.status).toBe(200);
      expect(uk.body.items.map((item) => item.id)).toEqual(ids);
      expect(en.body.items.map((item) => item.id)).toEqual(ids);
      const [season, gifts, collection] = banners;
      expect(uk.body.items[0]).toMatchObject({
        layout: "card",
        title: season?.title?.uk,
        text: season?.text?.uk,
        href: "/catalog",
        image: { width: 1280, height: 640, alt: season?.imageAlt?.uk },
      });
      expect(en.body.items[0]?.title).toBe(season?.title?.en);
      // The second card has no alt text: a decorative picture.
      expect(en.body.items[1]).toMatchObject({ title: gifts?.title?.en, image: { alt: null } });
      expect(uk.body.items[2]).toMatchObject({
        layout: "image",
        title: null,
        text: null,
        image: { alt: collection?.imageAlt?.uk },
      });
      expect(en.body.items[2]?.image.alt).toBe(collection?.imageAlt?.en);
      // The image banner's own en picture differs from the default one uk shows; the cards share one picture per banner.
      expect(en.body.items[2]?.image.url).not.toBe(uk.body.items[2]?.image.url);
      expect(en.body.items[0]?.image.url).toBe(uk.body.items[0]?.image.url);
      for (const item of [...uk.body.items, ...en.body.items]) {
        expect(keyOf(item.image.url), item.image.url).toBeDefined();
      }
    });

    it("leaves an edited demo banner alone and creates a deleted one again, with the same id", async () => {
      const [first, second] = ids as [string, string];
      await pool.query("update banner set tone = 'accent' where id = $1", [second]);
      const deletedUploads = await bannerUploads([first]);
      const uploadIds = await pool.query<{ id: string }>(
        "select image_upload_id as id from banner where id = $1",
        [first],
      );
      await pool.query("delete from banner where id = $1", [first]);
      try {
        const run = await runSeedCommand(TEST_DATASET, env);
        expect(run.created.banners).toBe(1);
        expect(run.existing.banners).toBe(banners.length - 1);
        expect(run.images.uploaded).toBe(deletedUploads.length);
        const rows = await pool.query<{ id: string; tone: string; is_active: boolean }>(
          "select id, tone, is_active from banner where id = any($1::uuid[]) order by position",
          [[first, second]],
        );
        // Re-created at the end of the list, active; the edited one kept its change.
        expect(rows.rows).toEqual([
          { id: second, tone: "accent", is_active: true },
          { id: first, tone: banners[0]?.tone, is_active: true },
        ]);
      } finally {
        await pool.query("update banner set tone = $2 where id = $1", [second, banners[1]?.tone]);
        // The deleted banner's old upload is no longer referenced (kept by the media rules); remove it here.
        await pool.query("delete from media_upload where id = any($1::uuid[])", [
          uploadIds.rows.map((row) => row.id),
        ]);
      }
    });
  });

  describe("idempotency", () => {
    it("runs a second time without errors, duplicates or new rows", async () => {
      await expectSeedSplitOptions(pool, catalogSeed);
      await expectSeedSplitFlagsPreserved(pool, catalogSeed, () =>
        runSeedCommand(TEST_DATASET, env),
      );
      const before = await tableCounts();
      const demoRows = async () => ({
        price: await seedRowCount("price"),
        inventory_level: await seedRowCount("inventory_level"),
        stock_movement: await seedRowCount("stock_movement"),
      });
      const rowsBefore = await demoRows();
      const filesBefore = await filesUnder(mediaDir);
      const second = await runSeedCommand(TEST_DATASET, env);
      const after = await tableCounts();

      // `media_upload` included: no image is uploaded twice, and no file is added to the media directory.
      expect(after).toEqual(before);
      expect(await filesUnder(mediaDir)).toEqual(filesBefore);
      expect(second.images).toEqual({
        uploadsEnabled: true,
        uploaded: 0,
        existingWithoutImages: [],
      });
      // Named explicitly: a second run adds no price, no level and no journal row for the demo variants.
      expect(rowsBefore.price).toBeGreaterThan(0);
      expect(rowsBefore.inventory_level).toBeGreaterThan(0);
      expect(rowsBefore.stock_movement).toBeGreaterThan(0);
      expect(await demoRows()).toEqual(rowsBefore);
      expect(second.created).toEqual({
        attributes: 0,
        options: 0,
        productTypes: 0,
        brands: 0,
        categories: 0,
        products: 0,
        shippingMethods: 0,
        banners: 0,
      });
      expect(second.existing).toEqual(expectedCounts());
      expect(second.variantsCreated).toBe(0);
    });

    it("review m-9: creates the demo delivery methods INACTIVE (the pickup point one only with its provider loaded), once", async () => {
      const withCarrier = await runSeedCommand(TEST_DATASET, env, {
        extraShippingProviders: testShippingProviders(),
      });
      expect(withCarrier.created.shippingMethods).toBe(1);
      expect(withCarrier.skippedShippingMethods).toEqual([]);
      const rows = await pool.query<{
        code: string;
        kind: string;
        is_active: boolean;
        currency: string;
      }>(
        "select code, kind, is_active, currency from shipping_method where code = any($1) order by position",
        [shippingMethods.map((method) => method.code)],
      );
      expect(rows.rows).toEqual([
        { code: "demo_courier", kind: "address", is_active: false, currency: "UAH" },
        { code: "demo_pickup_point", kind: "pickup_point", is_active: false, currency: "UAH" },
        { code: "demo_store_pickup", kind: "store_pickup", is_active: false, currency: "UAH" },
      ]);
      const before = await tableCounts();
      const again = await runSeedCommand(TEST_DATASET, env, {
        extraShippingProviders: testShippingProviders(),
      });
      expect(again.created.shippingMethods).toBe(0);
      expect(again.existing.shippingMethods).toBe(shippingMethods.length);
      expect(await tableCounts()).toEqual(before);
    });

    it("review F9 of PR 209: names an existing demo product without images (it is never repaired) and says how to fix it", async () => {
      const [first] = products;
      const slug = first?.slug ?? "";
      const saved = await pool.query<Record<string, unknown>>(
        "select m.* from media m join product p on p.id = m.product_id where p.slug = $1",
        [slug],
      );
      await pool.query(
        "delete from media where product_id in (select id from product where slug = $1)",
        [slug],
      );
      try {
        const run = await runSeedCommand(TEST_DATASET, env);
        expect(run.images).toEqual({
          uploadsEnabled: true,
          uploaded: 0,
          existingWithoutImages: [slug],
        });
        expect(formatSummary(run)).toContain(
          `images missing on existing products (never repaired by the seed, seeds/README.md): ${slug}`,
        );
      } finally {
        for (const row of saved.rows) {
          const columns = Object.keys(row);
          await pool.query(
            `insert into media (${columns.map((column) => `"${column}"`).join(", ")})
             values (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
            columns.map((column) => row[column]),
          );
        }
      }
    });

    it("leaves an entity that exists alone, even when its content differs from the seed", async () => {
      await pool.query(
        `update brand set name = '{"uk":"Змінено","en":"Edited"}'::jsonb where slug = $1`,
        [brands[0]?.slug],
      );
      await runSeedCommand(TEST_DATASET, env);
      const row = await pool.query<{ name: Record<string, string> }>(
        "select name from brand where slug = $1",
        [brands[0]?.slug],
      );
      expect(row.rows[0]?.name).toEqual({ uk: "Змінено", en: "Edited" });
    });
  });

  describe("demo synonym groups with search on (search plan step 11)", () => {
    it("creates every demo group once, through the admin API's rules, and a second run adds nothing", async () => {
      await pool.query("delete from search_synonym_group where terms && $1::text[]", [
        demoSynonymTerms,
      ]);
      const first = await runSeedCommand(TEST_DATASET, { ...env, ...SEARCH_ON });
      expect(first.synonymGroups).toEqual({
        searchEnabled: true,
        created: synonymGroups.length,
        existing: 0,
        skippedLocales: [],
      });
      expect(formatSummary(first)).toContain(
        `synonym groups created ${String(synonymGroups.length).padStart(3)}, existing   0`,
      );
      expect(await demoSynonymRows()).toEqual(
        [...synonymGroups]
          .map((group) => ({ locale: group.locale, terms: [...group.terms] }))
          .sort((a, b) => a.locale.localeCompare(b.locale)),
      );

      const before = await tableCounts();
      const second = await runSeedCommand(TEST_DATASET, { ...env, ...SEARCH_ON });
      expect(second.synonymGroups).toEqual({
        searchEnabled: true,
        created: 0,
        existing: synonymGroups.length,
        skippedLocales: [],
      });
      expect(await tableCounts()).toEqual(before);
    });

    it("leaves a group an admin edited alone (found by any of its terms) and re-creates one that was deleted", async () => {
      const [edited, deleted] = synonymGroups;
      if (edited === undefined || deleted === undefined) throw new Error("two demo groups needed");
      await runSeedCommand(TEST_DATASET, { ...env, ...SEARCH_ON });
      // The admin keeps one demo term and adds a term of their own.
      await pool.query(
        "update search_synonym_group set terms = array[$2, 'admin-term'] where locale = $1 and terms && $3::text[]",
        [edited.locale, edited.terms[0], [...edited.terms]],
      );
      await pool.query(
        "delete from search_synonym_group where locale = $1 and terms && $2::text[]",
        [deleted.locale, [...deleted.terms]],
      );
      const again = await runSeedCommand(TEST_DATASET, { ...env, ...SEARCH_ON });
      expect(again.synonymGroups.created).toBe(1);
      expect(again.synonymGroups.existing).toBe(synonymGroups.length - 1);
      const rows = await pool.query<{ terms: string[] }>(
        "select terms from search_synonym_group where locale = $1 and terms && $2::text[]",
        [edited.locale, [...edited.terms]],
      );
      expect(rows.rows).toEqual([{ terms: [edited.terms[0], "admin-term"] }]);
      await pool.query("delete from search_synonym_group where 'admin-term' = any(terms)");
    });

    it("creates a demo group although a group of the OTHER locale holds one of its terms (review F3)", async () => {
      const english = synonymGroups.find((group) => group.locale === "en");
      if (english === undefined) throw new Error("an en demo group needed");
      await pool.query("delete from search_synonym_group where terms && $1::text[]", [
        demoSynonymTerms,
      ]);
      // An admin's uk group shares a term with the en demo group: only a group of the same locale makes it existing.
      await pool.query(
        "insert into search_synonym_group (locale, terms) values ('uk', array[$1, 'admin-uk-term'])",
        [english.terms[0]],
      );
      try {
        const run = await runSeedCommand(TEST_DATASET, { ...env, ...SEARCH_ON });
        expect(run.synonymGroups.created).toBe(synonymGroups.length);
        expect(run.synonymGroups.existing).toBe(0);
        const rows = await pool.query<{ terms: string[] }>(
          "select terms from search_synonym_group where locale = 'en' and terms = $1::text[]",
          [[...english.terms]],
        );
        expect(rows.rows).toHaveLength(1);
      } finally {
        await pool.query("delete from search_synonym_group where 'admin-uk-term' = any(terms)");
      }
    });

    it("skips and reports the groups of a locale the shop does not serve", async () => {
      await pool.query("delete from search_synonym_group where terms && $1::text[]", [
        demoSynonymTerms,
      ]);
      const ukOnly = await runSeedCommand(TEST_DATASET, {
        ...env,
        ...SEARCH_ON,
        LOCALES: "uk",
        DEFAULT_LOCALE: "uk",
      });
      const uk = synonymGroups.filter((group) => group.locale === "uk").length;
      expect(ukOnly.synonymGroups).toEqual({
        searchEnabled: true,
        created: uk,
        existing: 0,
        skippedLocales: ["en"],
      });
      expect(formatSummary(ukOnly)).toContain("skipped (locale not in LOCALES): en");
      expect(new Set((await demoSynonymRows()).map((row) => row.locale))).toEqual(new Set(["uk"]));
    });
  });

  describe("failures are loud", () => {
    it("rejects invalid seed data with the validation errors of the admin API and creates nothing", async () => {
      const [template] = products;
      if (template === undefined) {
        throw new Error("The demo seed has no products.");
      }
      const before = await tableCounts();
      const broken = {
        ...catalogSeed,
        products: [
          {
            ...template,
            slug: "demo-broken-product",
            attributes: { material: "no_such_material" },
          },
        ],
      };
      const failure = await runSeedCommand(TEST_DATASET, env, { seed: broken }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ProblemException);
      expect((failure as ProblemException).code).toBe("validation_failed");
      expect(JSON.stringify((failure as ProblemException).errors)).toContain("material");
      expect(await tableCounts()).toEqual(before);
    });

    it("fails when seed data refers to something that does not exist", async () => {
      const [template] = products;
      if (template === undefined) {
        throw new Error("The demo seed has no products.");
      }
      const broken = {
        ...catalogSeed,
        products: [{ ...template, slug: "demo-broken-reference", brandSlug: "no-such-brand" }],
      };
      await expect(runSeedCommand(TEST_DATASET, env, { seed: broken })).rejects.toThrow(
        'Seed data refers to a brand "no-such-brand" that does not exist.',
      );
    });

    it("fails on an image file that does not exist before it creates anything", async () => {
      const [template] = products;
      if (template === undefined) {
        throw new Error("The demo seed has no products.");
      }
      const before = await tableCounts();
      const broken = {
        ...catalogSeed,
        products: [
          {
            ...template,
            slug: "demo-missing-image",
            media: [{ file: "no-such-image.webp", alt: { uk: "Немає", en: "Missing" } }],
          },
        ],
      };
      await expect(runSeedCommand(TEST_DATASET, env, { seed: broken })).rejects.toThrow(
        /no-such-image\.webp/,
      );
      expect(await tableCounts()).toEqual(before);
    });

    it("does not invent a default for a missing DATABASE_URL", async () => {
      await expect(runSeedCommand(TEST_DATASET, {})).rejects.toThrow(/DATABASE_URL/);
    });
  });

  describe("production guard", () => {
    it("refuses NODE_ENV=production unless the explicit flag is given", () => {
      expect(() => assertSeedAllowed({ NODE_ENV: "production" }, [])).toThrow(/Refusing to seed/);
      expect(() => assertSeedAllowed({ NODE_ENV: "production" }, ["--other"])).toThrow(
        /Refusing to seed/,
      );
      expect(() =>
        assertSeedAllowed({ NODE_ENV: "production" }, [ALLOW_PRODUCTION_FLAG]),
      ).not.toThrow();
      expect(() => assertSeedAllowed({ NODE_ENV: "development" }, [])).not.toThrow();
      expect(() => assertSeedAllowed({}, [])).not.toThrow();
    });

    it.each(["Production", "PRODUCTION", " production ", "\tProduction\n"])(
      "compares NODE_ENV case-insensitively and trimmed (%j)",
      (nodeEnv) => {
        expect(() => assertSeedAllowed({ NODE_ENV: nodeEnv }, [])).toThrow(/Refusing to seed/);
        expect(() =>
          assertSeedAllowed({ NODE_ENV: nodeEnv }, [ALLOW_PRODUCTION_FLAG]),
        ).not.toThrow();
      },
    );

    it.each([
      "postgres://u:p@127.0.0.1:5432/shop_prod",
      "postgres://u:p@127.0.0.1:5432/fluxkit",
      "postgres://u:p@127.0.0.1:5432/shop_test_backup",
      "postgres://u:p@127.0.0.1:5432/",
      "not a url",
    ])("refuses database %s unless the explicit flag is given", (databaseUrl) => {
      expect(() => assertSeedAllowed({ DATABASE_URL: databaseUrl }, [])).toThrow(
        /Refusing to seed/,
      );
      expect(() =>
        assertSeedAllowed({ DATABASE_URL: databaseUrl }, [ALLOW_PRODUCTION_FLAG]),
      ).not.toThrow();
    });

    it.each(["shop_test", "shop_dev", "shop_demo", "shop_local", "SHOP_DEMO"])(
      "accepts a database named %s in a non-production environment",
      (name) => {
        const databaseUrl = `postgres://u:p@127.0.0.1:5432/${name}?sslmode=disable`;
        expect(() => assertSeedAllowed({ DATABASE_URL: databaseUrl }, [])).not.toThrow();
      },
    );

    it("does not let a safe database name override NODE_ENV=production", () => {
      const env = {
        NODE_ENV: "production",
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/shop_dev",
      };
      expect(() => assertSeedAllowed(env, [])).toThrow(/Refusing to seed/);
    });

    it("stops the command before it touches the database", async () => {
      const before = await tableCounts();
      await expect(
        runSeedCommand(TEST_DATASET, { ...env, NODE_ENV: "production" }),
      ).rejects.toThrow(/Refusing to seed/);
      // A guard that ran too late would fail on the missing DATABASE_URL instead.
      await expect(runSeedCommand(TEST_DATASET, { NODE_ENV: "production" })).rejects.toThrow(
        /Refusing to seed/,
      );
      expect(await tableCounts()).toEqual(before);
    });
  });

  // Last: it removes the demo catalog the tests above read and seeds it again without images.
  describe("uploads switched off (MEDIA_STORAGE_DRIVER=none)", () => {
    it("creates the products without images, uploads nothing and says why", async () => {
      await removeSeedRows();
      const uploadsBefore = await pool.query<{ count: number }>(
        "select count(*)::int as count from media_upload",
      );
      const filesBefore = await filesUnder(mediaDir);
      const summary = await runSeedCommand(TEST_DATASET, {
        DATABASE_URL: requireTestDatabaseUrl(),
        MEDIA_STORAGE_DRIVER: "none",
      });
      expect(summary.created.products).toBe(products.length);
      expect(summary.created.banners).toBe(0);
      expect(summary.images).toEqual({
        uploadsEnabled: false,
        uploaded: 0,
        existingWithoutImages: [],
      });
      expect(formatSummary(summary)).toContain(
        "images not uploaded: MEDIA_STORAGE_DRIVER is none (products created without images, home banners not created: a banner needs a picture)",
      );
      const demoBannerRows = await pool.query("select id from banner where id = any($1::uuid[])", [
        banners.map((item) => item.id),
      ]);
      expect(demoBannerRows.rows).toEqual([]);
      expect(await demoMediaRows()).toEqual([]);
      const uploadsAfter = await pool.query<{ count: number }>(
        "select count(*)::int as count from media_upload",
      );
      expect(uploadsAfter.rows).toEqual(uploadsBefore.rows);
      expect(await filesUnder(mediaDir)).toEqual(filesBefore);
    });
  });
});
