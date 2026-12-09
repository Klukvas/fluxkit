import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProblemBody } from "../../../common/problem.filter.js";
import { startApp, type RunningApp } from "../../../test/app.js";
import {
  caller,
  createCatalogFixture,
  type Call,
  type CatalogFixture,
} from "../../../test/catalog-fixtures.js";
import { requireTestDatabaseUrl } from "../../../test/env.js";
import { ensureMigrated } from "../../../test/migrate.js";
import type { ProductDetailResponse } from "../products/products.schemas.js";
import type { VariantResponse } from "./variants.schemas.js";

/**
 * `maxOrderQuantity` on the admin variant routes (ADR 0072): optional on create and update, an integer from 1 to 999 or
 * `null` to clear, carried by every variant response, and shown on the store product detail.
 */
describe("variant max order quantity (real app, real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let running: RunningApp;
  let call: Call;
  let fx: CatalogFixture;
  let counter = 0;

  async function createProduct(): Promise<ProductDetailResponse> {
    counter += 1;
    const result = await call<ProductDetailResponse>("POST", "/admin/products", {
      productTypeId: fx.teeTypeId,
      title: { uk: `Ліміт ${fx.runId} ${counter}`, en: `Limit ${fx.runId} ${counter}` },
      attributes: { [fx.materialAttributeCode]: "cotton" },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    return result.body;
  }

  const variantPath = (productId: string, variantId = "") =>
    `/admin/products/${productId}/variants${variantId === "" ? "" : `/${variantId}`}`;

  async function limitInDatabase(variantId: string): Promise<number | null | undefined> {
    const result = await pool.query<{ max_order_quantity: number | null }>(
      "select max_order_quantity from variant where id = $1",
      [variantId],
    );
    return result.rows[0]?.max_order_quantity;
  }

  /** A product with a red and a blue variant, the blue one deleted so it can be created again through the API. */
  async function productWithFreeBlue(): Promise<ProductDetailResponse> {
    const product = await createProduct();
    const put = await call<ProductDetailResponse>("PUT", `/admin/products/${product.id}/options`, {
      options: [
        { optionId: fx.color.id, valueIds: [fx.color.values["red"], fx.color.values["blue"]] },
      ],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const blue = put.body.variants.find((variant) => variant.optionSignature.endsWith("=blue"));
    expect((await call("DELETE", variantPath(product.id, blue?.id))).status).toBe(204);
    return product;
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp();
    call = caller(() => running.baseUrl);
    fx = await createCatalogFixture(call);
  });

  afterAll(async () => {
    await running.app.close();
    await fx.cleanup(pool);
    await pool.end();
  });

  it("starts without a limit and shows the field in every admin variant response", async () => {
    const product = await createProduct();
    const variant = product.variants[0];
    expect(variant?.maxOrderQuantity).toBeNull();
    const single = await call<VariantResponse>("GET", variantPath(product.id, variant?.id));
    expect(single.body.maxOrderQuantity).toBeNull();
    const listed = await call<{ items: VariantResponse[] }>("GET", variantPath(product.id));
    expect(listed.body.items[0]?.maxOrderQuantity).toBeNull();
  });

  it("accepts a limit on create and stores it", async () => {
    const product = await productWithFreeBlue();
    const created = await call<VariantResponse>("POST", variantPath(product.id), {
      optionValueIds: [fx.color.values["blue"]],
      maxOrderQuantity: 7,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.maxOrderQuantity).toBe(7);
    expect(await limitInDatabase(created.body.id)).toBe(7);
  });

  it("sets, keeps and clears the limit on update, the product detail following", async () => {
    const product = await createProduct();
    const variantId = product.variants[0]?.id ?? "";
    const path = variantPath(product.id, variantId);

    const set = await call<VariantResponse>("PATCH", path, { maxOrderQuantity: 999 });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.maxOrderQuantity).toBe(999);
    const lowered = await call<VariantResponse>("PATCH", path, { maxOrderQuantity: 1 });
    expect(lowered.body.maxOrderQuantity).toBe(1);

    // A patch without the field leaves it as it is.
    const other = await call<VariantResponse>("PATCH", path, { allowBackorder: true });
    expect(other.body).toMatchObject({ allowBackorder: true, maxOrderQuantity: 1 });
    const detail = await call<ProductDetailResponse>("GET", `/admin/products/${product.id}`);
    expect(detail.body.variants[0]?.maxOrderQuantity).toBe(1);

    const cleared = await call<VariantResponse>("PATCH", path, { maxOrderQuantity: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.maxOrderQuantity).toBeNull();
    expect(await limitInDatabase(variantId)).toBeNull();
  });

  it("refuses 0, 1000, 2.5 and strings with 400 validation_failed at maxOrderQuantity", async () => {
    const product = await createProduct();
    const variantId = product.variants[0]?.id ?? "";
    const path = variantPath(product.id, variantId);
    const cases: [unknown, string][] = [
      [0, "too_small"],
      [-1, "too_small"],
      [1000, "too_big"],
      [2.5, "invalid_type"],
      ["3", "invalid_type"],
    ];
    for (const [value, code] of cases) {
      const patched = await call<ProblemBody>("PATCH", path, { maxOrderQuantity: value });
      expect(patched.status, JSON.stringify(value)).toBe(400);
      expect(patched.body.code).toBe("validation_failed");
      expect(patched.body.errors, JSON.stringify(value)).toContainEqual(
        expect.objectContaining({ path: "maxOrderQuantity", code }),
      );
      const created = await call<ProblemBody>("POST", variantPath(product.id), {
        optionValueIds: [],
        maxOrderQuantity: value,
      });
      expect(created.status, JSON.stringify(value)).toBe(400);
      expect(created.body.errors).toContainEqual(
        expect.objectContaining({ path: "maxOrderQuantity", code }),
      );
    }
    expect(await limitInDatabase(variantId)).toBeNull();
  });

  it("shows the limit on the store product detail", async () => {
    const product = await createProduct();
    const variantId = product.variants[0]?.id ?? "";
    await pool.query("insert into price (variant_id, currency, amount) values ($1, 'UAH', 100)", [
      variantId,
    ]);
    expect((await call("POST", `/admin/products/${product.id}/publish`)).status).toBe(200);
    const store = () =>
      call<{ variants: { id: string; maxOrderQuantity: number | null }[] }>(
        "GET",
        `/store/products/${product.slug}`,
      );
    expect((await store()).body.variants).toEqual([
      expect.objectContaining({ id: variantId, maxOrderQuantity: null }),
    ]);
    await call("PATCH", variantPath(product.id, variantId), { maxOrderQuantity: 4 });
    expect((await store()).body.variants).toEqual([
      expect.objectContaining({ id: variantId, maxOrderQuantity: 4 }),
    ]);
  });
});
