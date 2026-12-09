import type { ProductOption } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { catalogPath } from "../lib/catalog-query";
import { formatMoney } from "../lib/money";
import { cardDisplay, type CardDisplayInput } from "../lib/product-card-model";
import { option, product, summary, variant, category } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { CatalogView } from "./catalog-view";
import { JsonLd } from "./json-ld";
import { GridCard } from "./cards/grid-card";
import { ProductDetails } from "./product-details";
import { ProductGrid } from "./product-grid";
import { ProductPurchaseView } from "./product-purchase";
import { StoreImage } from "./store-image";
import { leftoverText, sentinelTranslator, textAttributes } from "./test-helpers";

// The lists render the template's built-in cards here, whatever a fork registers in `cards/custom.ts` (plan L2,
// `test-support/template-defaults.ts`); the fork's own cards, the fork run (`vitest.brand-fork.config.ts`).
vi.mock("./cards/custom", () => import("../test-support/template-defaults"));

const { uk, en } = messagesByLocale;

const t = sentinelTranslator();
const hosts = ["cdn.example.com"];
const money = (amount: number) => formatMoney({ amount, currency: "UAH" }, 2, "uk");

/** Strips money text and the glyphs of the quantity buttons and breadcrumbs (data and symbols, not words) before the "no words" check. */
function withoutMoney(html: string): string {
  return html
    .replaceAll(money(1999), "")
    .replaceAll(money(2999), "")
    .replaceAll(money(2599), "")
    .replaceAll("\u2212", "")
    .replaceAll("+", "")
    .replaceAll("/", "");
}

/** Option names and value names become sentinels, as the API's own text would be. */
function named(...options: ProductOption[]): ProductOption[] {
  return options.map((entry) => ({
    ...entry,
    name: `§${entry.code}`,
    values: entry.values.map((value) => ({ ...value, name: `§${value.code}` })),
  }));
}

describe("StoreImage", () => {
  it("renders a next/image with explicit dimensions, lazy by default and eager when above the fold", () => {
    const lazy = renderToStaticMarkup(
      <StoreImage
        src="https://cdn.example.com/a.jpg"
        alt="Front"
        width={480}
        height={480}
        sizes="50vw"
      />,
    );
    expect(lazy).toContain("<img");
    expect(lazy).toContain('alt="Front"');
    expect(lazy).toContain('width="480"');
    expect(lazy).toContain('height="480"');
    expect(lazy).toContain('loading="lazy"');
    expect(lazy).toContain("/_next/image?url=");
    const eager = renderToStaticMarkup(
      <StoreImage
        src="https://cdn.example.com/a.jpg"
        alt="Front"
        width={480}
        height={480}
        sizes="50vw"
        eager
      />,
    );
    expect(eager).toContain('loading="eager"');
    expect(eager).toContain('fetchPriority="high"');
  });

  it("renders the token-styled placeholder, never an <img>, without a source", () => {
    const html = renderToStaticMarkup(
      <StoreImage src={null} alt="Front" width={480} height={480} sizes="50vw" />,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Front"');
    expect(html).toContain("bg-muted");
  });
});

/** The default (`grid`) card of one list item, as `ProductGrid` renders it. */
function ProductCard(props: CardDisplayInput & { headingLevel: "h2" | "h3" }) {
  return (
    <GridCard
      card={cardDisplay(props)}
      headingLevel={props.headingLevel}
      eager={false}
      locale={props.locale}
      t={props.t}
    />
  );
}

describe("ProductCard (the grid card)", () => {
  const base = {
    locale: "uk" as const,
    t,
    exponent: 2,
    imageHosts: hosts,
    brandPath: "/catalog?brand=demo-brand",
    headingLevel: "h2" as const,
  };

  it("links the title to the product, the brand to the filtered catalog, and shows price and availability", () => {
    const html = renderToStaticMarkup(
      <ProductCard {...base} product={summary("demo-shirt", { title: "§shirt" }, "low_stock")} />,
    );
    expect(html).toContain('href="/uk/p/demo-shirt"');
    expect(html).toContain('href="/uk/catalog?brand=demo-brand"');
    expect(html).toContain(money(1999));
    expect(html).toContain("§availability.low_stock");
    expect(html.match(/<h2[ >]/g)).toHaveLength(1);
  });

  it("encodes the slug in the link", () => {
    const html = renderToStaticMarkup(
      <ProductCard {...base} product={summary("a b/c", { title: "§x" })} />,
    );
    expect(html).toContain('href="/uk/p/a%20b%2Fc"');
  });

  it("shows 'from <lowest price>' when the variants differ, and a plain price when they do not", () => {
    const range = renderToStaticMarkup(
      <ProductCard
        {...base}
        product={summary("r", { title: "§r", price: { from: 1999, to: 2999, currency: "UAH" } })}
      />,
    );
    expect(range).toContain(`§catalog.price.from`);
    expect(range).not.toContain(money(2999));
    const single = renderToStaticMarkup(
      <ProductCard {...base} product={summary("s", { title: "§s" })} />,
    );
    expect(single).not.toContain("§catalog.price.from");
  });

  it("shows the brand as plain text when there is no filter link, and nothing without a brand", () => {
    const plain = renderToStaticMarkup(
      <ProductCard {...base} brandPath={null} product={summary("s", { title: "§s" })} />,
    );
    expect(plain).toContain("§brand");
    expect(plain).not.toContain("brand=");
    const none = renderToStaticMarkup(
      <ProductCard
        {...base}
        brandPath={null}
        product={summary("s", { title: "§s", brand: null })}
      />,
    );
    expect(none).not.toContain("§brand");
  });

  it("uses the next/image only for an allowed host; any other host or no image gets the placeholder", () => {
    const allowed = renderToStaticMarkup(
      <ProductCard
        {...base}
        product={summary("a", {
          title: "§a",
          image: { url: "https://cdn.example.com/a.jpg", alt: "Alt text" },
        })}
      />,
    );
    expect(allowed).toContain("<img");
    expect(allowed).toContain('alt="Alt text"');
    const other = renderToStaticMarkup(
      <ProductCard
        {...base}
        product={summary("b", {
          title: "§b",
          image: { url: "https://example.com/placeholder/b.jpg", alt: "Alt text" },
        })}
      />,
    );
    expect(other).not.toContain("<img");
    expect(other).toContain('aria-label="Alt text"');
    const missing = renderToStaticMarkup(
      <ProductCard {...base} product={summary("c", { title: "§c" })} />,
    );
    expect(missing).not.toContain("<img");
    // The alt text is never empty for an informative image: without an image alt the title names it.
    expect(missing).toContain('aria-label="§c"');
  });
});

describe("ProductGrid", () => {
  const products = Array.from({ length: 6 }, (_, i) => summary(`p${i}`, { title: `§p${i}` }));
  const html = renderToStaticMarkup(
    <ProductGrid
      products={products}
      locale="uk"
      t={t}
      exponent={2}
      imageHosts={hosts}
      headingLevel="h2"
      brandPathFor={(slug) => catalogPath("/catalog", { brand: slug })}
      label="§list"
    />,
  );

  it("is a labelled list with one item per product", () => {
    expect(html).toContain('aria-label="§list"');
    expect(html.match(/<li[ >]/g)).toHaveLength(6);
  });
});

describe("CatalogView", () => {
  const products = {
    items: [summary("a", { title: "§a" }), summary("b", { title: "§b" })],
    total: 60,
    limit: 24,
    offset: 24,
  };
  const props = {
    locale: "uk" as const,
    t,
    heading: "§heading",
    description: null,
    breadcrumbs: [{ label: "§home", href: "/uk" }, { label: "§heading" }],
    products,
    page: 2,
    pageCount: 3,
    exponent: 2,
    imageHosts: hosts,
    basePath: "/catalog",
    subcategories: [],
    brand: null,
    isCategory: false,
  };

  it("has one h1, h2 product titles, a breadcrumb with aria-current and the translated count", () => {
    const html = renderToStaticMarkup(<CatalogView {...props} />);
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect([...html.matchAll(/<h([1-6])[ >]/g)].map((m) => m[1])).toEqual(["1", "2", "2"]);
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("§catalog.count:60");
    expect(html).toContain('aria-label="§breadcrumbs.label"');
  });

  // Plan 2026-11-08-design-changeability.md, L2/L5: the SQL listing (search off) offers the same list/grid switch.
  it("offers the list/grid switch next to the count, grid current, and keeps `view=list` in every list link", () => {
    const grid = renderToStaticMarkup(<CatalogView {...props} />);
    expect(grid).toMatch(
      /<a [^>]*href="\/uk\/catalog\?page=2"[^>]*aria-current="true"[^>]*>§catalog\.view\.grid</,
    );
    expect(grid).toMatch(
      /<a [^>]*href="\/uk\/catalog\?page=2&amp;view=list"[^>]*>§catalog\.view\.list</,
    );
    const list = renderToStaticMarkup(
      <CatalogView {...props} view="list" brand={{ slug: "acme", name: "§acme" }} />,
    );
    expect(list).toMatch(/<a [^>]*aria-current="true"[^>]*>§catalog\.view\.list</);
    expect(list).toContain('class="grid grid-cols-1 gap-4"');
    expect(list).toContain('href="/uk/catalog?brand=acme&amp;page=3&amp;view=list"');
    expect(list).toContain('href="/uk/catalog?view=list"');
    expect(list).toContain('href="/uk/catalog?brand=demo-brand&amp;view=list"');
  });

  it("links pages with the brand kept, page 1 without a page parameter, next and previous as rel links", () => {
    const html = renderToStaticMarkup(
      <CatalogView {...props} brand={{ slug: "acme", name: "§acme" }} />,
    );
    expect(html).toContain('href="/uk/catalog?brand=acme"');
    expect(html).toContain('href="/uk/catalog?brand=acme&amp;page=3"');
    expect(html).toContain('rel="next"');
    expect(html).toContain('rel="prev"');
    expect(html).toContain('aria-current="page"');
  });

  it("shows the active brand filter with a link that clears it (and the page)", () => {
    const html = renderToStaticMarkup(
      <CatalogView {...props} basePath="/c/shoes" brand={{ slug: "acme", name: "§acme" }} />,
    );
    expect(html).toContain("§catalog.filter.brand");
    expect(html).toContain('href="/uk/c/shoes"');
    expect(html).toContain("§catalog.filter.clear");
  });

  it("links the subcategories under an h2", () => {
    const html = renderToStaticMarkup(
      <CatalogView {...props} subcategories={[category("tops", [], { name: "§tops" })]} />,
    );
    expect(html).toContain('href="/uk/c/tops"');
    expect(html).toContain("§catalog.subcategories");
  });

  it("shows the right empty state: no products, empty category, no products for a brand", () => {
    const empty = { items: [], total: 0, limit: 24, offset: 0 };
    const none = renderToStaticMarkup(
      <CatalogView {...props} products={empty} page={1} pageCount={0} />,
    );
    expect(none).toContain("§catalog.empty.title");
    expect(none).not.toContain("<ul");
    const emptyCategory = renderToStaticMarkup(
      <CatalogView {...props} products={empty} page={1} pageCount={0} isCategory />,
    );
    expect(emptyCategory).toContain("§catalog.category.empty.title");
    expect(emptyCategory).toContain('href="/uk/catalog"');
    const emptyBrand = renderToStaticMarkup(
      <CatalogView
        {...props}
        products={empty}
        page={1}
        pageCount={0}
        brand={{ slug: "acme", name: "acme" }}
      />,
    );
    expect(emptyBrand).toContain("§catalog.filter.empty.title");
    expect(emptyBrand).toContain('href="/uk/catalog"');
  });

  it("renders a description as text, keeping line breaks and escaping markup", () => {
    const html = renderToStaticMarkup(
      <CatalogView {...props} description={"line one\n<script>alert(1)</script>"} />,
    );
    expect(html).toContain("whitespace-pre-line");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("has no hardcoded text", () => {
    const html = withoutMoney(renderToStaticMarkup(<CatalogView {...props} />));
    expect(leftoverText(html)).toBe("");
    for (const value of textAttributes(html)) expect(value.startsWith("§"), value).toBe(true);
  });
});

describe("ProductPurchaseView", () => {
  const multi = product({
    id: "p1",
    title: "§title",
    options: named(option("flavor", ["mint", "lemon"]), option("pack", ["six", "twelve"])),
    variants: [
      variant("mint-six", { flavor: "mint", pack: "six" }, { sku: "SKU-1" }),
      variant(
        "mint-twelve",
        { flavor: "mint", pack: "twelve" },
        { price: { amount: 2999, currency: "UAH", compareAtAmount: 3999 } },
      ),
      variant("lemon-twelve", { flavor: "lemon", pack: "twelve" }),
    ],
    price: { from: 1999, to: 2999, currency: "UAH" },
  });
  const gallery = [
    { src: "https://cdn.example.com/a.jpg", alt: "§A", optionValueId: null },
    { src: null, alt: null, optionValueId: null },
  ];
  const added = async () => ({ status: "added" as const });
  const view = (overrides: Partial<Parameters<typeof ProductPurchaseView>[0]> = {}) =>
    renderToStaticMarkup(
      <ProductPurchaseView
        onAddToCart={added}
        product={multi}
        gallery={gallery}
        exponent={2}
        locale="uk"
        t={t}
        brand={{ name: "§brand", path: "/catalog?brand=demo-brand" }}
        {...overrides}
      />,
    );

  // Review SQ-02 (2026-11-02): "add 1 more" to a line of 999 said "exceeds the allowed quantity" with no word of the 999.
  const inCart = (quantity: number, insufficientStock = false, maxQuantity: number | null = null) =>
    new Map([["mint-six", { quantity, insufficientStock, maxQuantity }]]);

  it("says how many of the chosen variant are already in the cart and caps the stepper at the room left", () => {
    const html = view({ cartLines: inCart(990) });
    expect(html).toContain("§product.quantity.inCart");
    expect(html).toMatch(
      /<input[^>]*id="product-quantity"[^>]*max="9"|max="9"[^>]*id="product-quantity"/,
    );
    expect(view()).not.toContain("§product.quantity.inCart");
  });

  it("names the cart's quantity and disables the button when the line is already at the limit", () => {
    const html = view({ cartLines: inCart(999) });
    expect(html).toContain("§product.quantity.atLimit");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-disabled="true"/);
  });

  // Plan 2026-11-03: the cart's line says the checkout would refuse it for stock; adding more cannot help.
  it("allows no more when the cart's line already exceeds the stock, naming the count when the API gives one", () => {
    const counted = view({ cartLines: inCart(8, true, 3) });
    // Review m2: a plural form by the available count ("only 1 is available", never "only 1 are").
    expect(counted).toContain("§product.quantity.stockLimit:3");
    // A count of 0 (a multi-location shop's default location) says "more than the shop has", never "only 0".
    const zero = view({ cartLines: inCart(2, true, 0) });
    expect(zero).toContain("§product.quantity.stockShort");
    expect(zero).not.toContain("§product.quantity.stockLimit");
    const real = (messages: Record<string, string>, locale: "uk" | "en", available: number) =>
      renderToStaticMarkup(
        <ProductPurchaseView
          onAddToCart={added}
          product={multi}
          gallery={gallery}
          exponent={2}
          locale={locale}
          t={createTranslator(messages, locale)}
          brand={null}
          cartLines={inCart(8, true, available)}
        />,
      );
    expect(real(en, "en", 1)).toContain("only 1 is available");
    expect(real(en, "en", 3)).toContain("only 3 are available");
    expect(real(uk, "uk", 1)).toContain("доступно лише 1 шт.");
    expect(counted).not.toContain("§product.quantity.atLimit");
    expect(counted).toMatch(/<button[^>]*type="submit"[^>]*aria-disabled="true"/);
    expect(counted).toContain('href="/uk/cart"');
    const uncounted = view({ cartLines: inCart(999, true, null) });
    expect(uncounted).toContain("§product.quantity.stockShort");
    expect(uncounted).toMatch(/<button[^>]*type="submit"[^>]*aria-disabled="true"/);
    expect(view({ cartLines: inCart(2) })).not.toContain("§product.quantity.stock");
  });

  // UX plan 2026-12-09, owner's Q3: while stock is low the product detail gives the orderable count; the stepper stops there.
  const withOrderable = (
    orderableQuantity: number | null,
    availability: "in_stock" | "low_stock" | "out_of_stock" = "low_stock",
  ) => ({
    ...multi,
    variants: multi.variants.map((entry) =>
      entry.id === "mint-six" ? { ...entry, orderableQuantity, availability } : entry,
    ),
  });
  const liveRegion = (html: string) =>
    /<div aria-live="polite" aria-atomic="true" class="empty:-mt-2">(.*?)<\/div>/.exec(html)?.[1];

  it("caps the stepper at the orderable count and says 'only N available' there, named by the field (Q3)", () => {
    const html = view({ product: withOrderable(1) });
    expect(html).toMatch(
      /<input[^>]*id="product-quantity"[^>]*max="1"|max="1"[^>]*id="product-quantity"/,
    );
    expect(liveRegion(html)).toBe(
      '<p id="product-quantity-stock" class="text-sm text-muted-foreground">§product.quantity.stockOnly</p>',
    );
    expect(html).toMatch(/aria-describedby="product-quantity-stock"/);
    // Below the bound the region stays mounted and says nothing.
    const roomy = view({ product: withOrderable(4) });
    expect(roomy).toMatch(/max="4"/);
    expect(liveRegion(roomy)).toBe("");
    // With some already in the cart: the count and the cart's share.
    expect(view({ product: withOrderable(2), cartLines: inCart(1) })).toContain(
      "§product.quantity.stockOnlyInCart",
    );
    const real = renderToStaticMarkup(
      <ProductPurchaseView
        onAddToCart={added}
        product={withOrderable(1)}
        gallery={gallery}
        exponent={2}
        locale="uk"
        t={createTranslator(uk, "uk")}
        brand={null}
      />,
    );
    expect(real).toContain("Доступно лише 1 шт.");
  });

  it("allows no more once the cart holds all the stock, inside the live region (Q3, Q14)", () => {
    const html = view({ product: withOrderable(3), cartLines: inCart(3) });
    expect(liveRegion(html)).toContain("§product.quantity.stockAll");
    expect(liveRegion(html)).toContain('href="/uk/cart"');
    expect(html).not.toContain("§product.quantity.inCart");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*border-dashed[^>]*aria-disabled="true"/);
    // A count at or above the order limit leaves the words to the limit.
    const limited = {
      ...withOrderable(3),
      variants: withOrderable(3).variants.map((entry) =>
        entry.id === "mint-six" ? { ...entry, maxOrderQuantity: 3 } : entry,
      ),
    };
    expect(liveRegion(view({ product: limited, cartLines: inCart(3) }))).toContain(
      "§product.quantity.atLimit",
    );
  });

  it("keeps the limit notes inside the always-mounted live region (Q14)", () => {
    expect(liveRegion(view({ cartLines: inCart(999) }))).toContain("§product.quantity.atLimit");
    expect(liveRegion(view({ cartLines: inCart(8, true, 3) }))).toContain(
      "§product.quantity.stockLimit:3",
    );
  });

  it("gives a sold-out variant no stock note, a disabled stepper and the unavailable add (colour review C1)", () => {
    const html = view({
      product: withOrderable(0, "out_of_stock"),
      preferredSelection: { flavor: "mint", pack: "six" },
    });
    expect(html).toContain("§availability.out_of_stock");
    expect(liveRegion(html)).toBe("");
    expect(html).toMatch(/<input[^>]*id="product-quantity"[^>]*disabled=""/);
    expect(html).toMatch(
      /aria-label="§product.quantity.increase"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="§product.quantity.increase"/,
    );
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*border-dashed[^>]*aria-disabled="true"/);
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*aria-disabled:opacity-50/);
    // A purchasable variant keeps the primary look.
    expect(view()).not.toMatch(/<button[^>]*type="submit"[^>]*border-dashed[ "]/);
  });

  it("outlines the active gallery thumbnail in ink, not only by its border colour (colour review C10)", () => {
    const html = view();
    expect(html).toMatch(
      /aria-pressed="true"[^>]*class="[^"]*border-primary outline-2 -outline-offset-4 outline-foreground[ "]/,
    );
    expect(html).toMatch(/aria-pressed="false"[^>]*class="[^"]*border-border /);
  });

  it("starts from the option values the address asks for", () => {
    const html = view({ preferredSelection: { flavor: "lemon" } });
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="lemon"/);
  });

  it("shows the low-stock badge without the PR 213 stop-gap note (the cart line now carries the stock hint)", () => {
    const low = product({
      ...multi,
      variants: [
        variant("mint-six", { flavor: "mint", pack: "six" }, { availability: "low_stock" }),
      ],
    });
    const html = view({ product: low });
    expect(html).toContain("§availability.low_stock");
    expect(html).not.toContain("§product.quantity.lowStock");
    expect((uk as Record<string, string>)["product.quantity.lowStock"]).toBeUndefined();
  });

  it("renders one radio group per option from the API's names, with the first available variant selected", () => {
    const html = view();
    expect(html.match(/<fieldset/g)).toHaveLength(2);
    expect(html).toContain("<legend");
    expect(html).toContain("§flavor");
    expect(html).toContain("§pack");
    expect(html.match(/type="radio"/g)).toHaveLength(4);
    expect(html.match(/checked=""/g)).toHaveLength(2);
    expect(html).toContain('value="mint"');
  });

  it("disables a value that has no sellable variant with the earlier choices", () => {
    const html = view();
    // (mint, six) and (mint, twelve) exist; (lemon, six) does not, but lemon is the first option: never disabled.
    // With flavor=mint selected every pack exists. The reverse hole: lemon has only twelve.
    const lemonOnly = view({
      product: product({
        ...multi,
        variants: [
          variant("lemon-twelve", { flavor: "lemon", pack: "twelve" }),
          variant("mint-six", { flavor: "mint", pack: "six" }),
        ],
      }),
    });
    // The first available variant is (lemon, twelve): "six" has no variant with lemon, "twelve" has.
    expect(lemonOnly).toMatch(/<input[^>]*disabled=""[^>]*value="six"/);
    expect(lemonOnly).not.toMatch(/<input[^>]*disabled=""[^>]*value="twelve"/);
    expect(lemonOnly).not.toMatch(/<input[^>]*disabled=""[^>]*value="lemon"/);
    expect(html).not.toMatch(/<input[^>]*type="radio"[^>]*disabled=""/);
  });

  it("shows no picker for a product with one default variant", () => {
    const html = view({
      product: product({ title: "§title", options: [], variants: [variant("only", {})] }),
    });
    expect(html).not.toContain("<fieldset");
    expect(html).toContain("§product.addToCart");
  });

  it("shows the selected variant's price and a struck-through compare-at price only when the API gives one", () => {
    const plain = view();
    expect(plain).toContain(money(1999));
    expect(plain).not.toContain("<s ");
    expect(plain).not.toContain("§product.compareAt.label");
    const sale = view({
      product: product({
        title: "§title",
        options: [],
        variants: [
          variant("only", {}, { price: { amount: 1999, currency: "UAH", compareAtAmount: 2599 } }),
        ],
      }),
    });
    expect(sale).toContain(money(2599));
    expect(sale).toMatch(/<s class="[^"]*">/);
    expect(sale).toContain("§product.compareAt.label");
  });

  it("shows the availability as text, never a quantity", () => {
    const low = view({
      product: product({
        title: "§title",
        options: [],
        variants: [variant("only", {}, { availability: "low_stock" })],
      }),
    });
    expect(low).toContain("§availability.low_stock");
    expect(low).not.toMatch(/\b\d+\s*(pcs|шт|left)/i);
  });

  it("offers the add button except for an out-of-stock variant, which gets a disabled button and the reason", () => {
    const sold = view({
      product: product({
        title: "§title",
        options: [],
        variants: [variant("only", {}, { availability: "out_of_stock" })],
      }),
    });
    expect(sold).toMatch(/<button[^>]*type="submit"[^>]*aria-disabled="true"/);
    expect(sold).toContain("§availability.out_of_stock");
    expect(sold).toContain('aria-describedby="product-availability"');
    // The server HTML disables every buy button until the island hydrated (below); a sellable variant is named "add to cart".
    expect(view()).toMatch(
      /<button[^>]*type="submit"[^>]*>[\s\S]*?<span aria-hidden="false" data-visible="true"[^>]*>§product\.addToCart<\/span>[\s\S]*?<\/button>/,
    );
    expect(view()).not.toContain("§availability.out_of_stock");
  });

  // UX round 2, batch 3A item 6: a tap before hydration posted the form natively and reloaded the page with nothing added.
  it("renders the buy button disabled and marked not ready in the server HTML, with a no-script line that says why", () => {
    const html = view();
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*disabled=""[^>]*data-ready="false"[^>]*>[\s\S]*?<span aria-hidden="false" data-visible="true"[^>]*>§product\.addToCart<\/span>[\s\S]*?<\/button>/,
    );
    expect(html).toContain(
      '<noscript><p class="text-sm text-muted-foreground">§productReady.noScript</p></noscript>',
    );
    expect(uk["productReady.noScript"]).toMatch(/JavaScript/);
    expect(en["productReady.noScript"]).toMatch(/JavaScript/);
  });

  it("limits the quantity to 1..999 and labels every control", () => {
    const html = view();
    expect(html).toMatch(/<input[^>]*type="number"[^>]*/);
    expect(html).toContain('min="1"');
    expect(html).toContain('max="999"');
    expect(html).toContain('aria-label="§product.quantity.label"');
    expect(html).toContain('aria-label="§product.quantity.decrease"');
    expect(html).toContain('aria-label="§product.quantity.increase"');
  });

  it("always renders the live region for the add result, empty until there is one", () => {
    expect(view()).toContain('<div role="status"');
  });

  it("has an h1 with the title and a brand link to the filtered catalog; the SKU is in the specifications (review D-08)", () => {
    const html = view();
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toContain('href="/uk/catalog?brand=demo-brand"');
    expect(html).not.toContain("SKU-1");
    expect(html).not.toContain("§product.sku");
    const withDetails = view({
      children: <ProductDetails t={t} description={null} attributes={[]} />,
    });
    expect(withDetails).toMatch(/<dt[^>]*>§product\.sku\.label<\/dt><dd[^>]*>SKU-1<\/dd>/);
    // A combination without a variant: the "none" mark, never a stale SKU.
    const none = view({
      children: <ProductDetails t={t} description={null} attributes={[]} />,
      preferredSelection: { flavor: "lemon", pack: "six" },
    });
    expect(none).toMatch(/<dd[^>]*>(SKU-[^<]*|§product\.sku\.none)<\/dd>/);
  });

  it("lays the page out in two columns from lg with a sticky summary on the right (review D-08)", () => {
    const html = view({ children: <ProductDetails t={t} description="§d" attributes={[]} /> });
    const summary = /<div data-product-summary="" class="([^"]*)"/.exec(html)?.[1] ?? "";
    for (const name of ["lg:sticky", "lg:col-span-5", "lg:row-span-2", "lg:self-start"]) {
      expect(summary.split(" ")).toContain(name);
    }
    // In the page order the summary comes right after the gallery and before the details (phones keep that order).
    expect(html.indexOf("data-product-summary")).toBeLessThan(
      html.indexOf("product-description-title"),
    );
    expect(html.indexOf('aria-label="§product.gallery.label"')).toBeLessThan(
      html.indexOf("data-product-summary"),
    );
  });

  it("shows the discount of a compare-at price, rounded down, with spoken text (review D-08)", () => {
    // mint-twelve: 29.99 instead of 39.99 = 25.006 %, shown as 25.
    const english = createTranslator(en, "en");
    const html = view({
      t: english,
      locale: "en",
      preferredSelection: { flavor: "mint", pack: "twelve" },
    });
    expect(html).toMatch(
      /<span aria-hidden="true"[^>]*bg-danger[^>]*>−25%<\/span><span class="sr-only">Save 25%<\/span>/,
    );
    // mint-six has no compare-at price: no badge.
    expect(view({ t: english, locale: "en" })).not.toContain("Save ");
  });

  it("strikes a sold-out value, keeps it selectable and names the CTA after the stock (review D-15)", () => {
    const stocked = product({
      ...multi,
      variants: [
        variant("mint-six", { flavor: "mint", pack: "six" }),
        variant(
          "mint-twelve",
          { flavor: "mint", pack: "twelve" },
          { availability: "out_of_stock" },
        ),
        variant("lemon-twelve", { flavor: "lemon", pack: "twelve" }),
      ],
    });
    const fine = view({ product: stocked });
    expect(fine).toMatch(
      /line-through[^"]*">§twelve<\/span><\/label><span id="p1-pack-twelve-sold-out" hidden="">§product\.soldOut</,
    );
    expect(fine).toContain('aria-describedby="p1-pack-twelve-sold-out"');
    expect(fine).toContain("§product.addToCart");
    expect(fine).not.toContain("§product.soldOut.hint");
    const out = view({ product: stocked, preferredSelection: { flavor: "mint", pack: "twelve" } });
    expect(out).toMatch(
      /<button[^>]*type="submit"[^>]*aria-disabled="true"[^>]*>[\s\S]*?<span aria-hidden="false" data-visible="true"[^>]*>§availability\.out_of_stock<\/span>[\s\S]*?<\/button>/,
    );
    expect(out).toContain("§product.soldOut.hint");
  });

  it("shows the trust bar from the config under the purchase form", () => {
    expect(view()).toContain('aria-label="§trust.label"');
  });

  it("renders a gallery group with one labelled button per image and the first image eager", () => {
    const html = view();
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="§product.gallery.label"');
    expect(html.match(/aria-pressed=/g)).toHaveLength(2);
    expect(html).toContain("§product.gallery.show");
  });

  it("renders a single placeholder, with no thumbnails, for a product without media", () => {
    const html = view({ gallery: [] });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("aria-pressed");
    expect(html).toContain('role="img"');
  });

  it("renders the server content passed as children after the purchase block", () => {
    const html = view({ children: <p>after-content</p> });
    expect(html.indexOf("after-content")).toBeGreaterThan(html.indexOf("§product.addToCart"));
  });

  // UX round 2, batch 3A item 7: the pre-selected values (the first sellable variant) were only a checked radio.
  describe("the chosen values and the option guide link", () => {
    const real = (
      locale: "uk" | "en",
      overrides: Partial<Parameters<typeof ProductPurchaseView>[0]> = {},
    ) =>
      renderToStaticMarkup(
        <ProductPurchaseView
          onAddToCart={added}
          product={multi}
          gallery={gallery}
          exponent={2}
          locale={locale}
          t={createTranslator(locale === "uk" ? uk : en, locale)}
          brand={null}
          {...overrides}
        />,
      );

    it("names the chosen values in option order, joined by a comma, before the pickers", () => {
      const html = real("uk");
      expect(html).toContain(
        '<p id="product-chosen" class="text-sm text-foreground">Обрано: §mint, §six</p>',
      );
      expect(html.indexOf('id="product-chosen"')).toBeLessThan(html.indexOf("<fieldset"));
      expect(real("en", { preferredSelection: { flavor: "lemon" } })).toContain(
        ">Selected: §lemon, §twelve</p>",
      );
    });

    it("says nothing about a choice on a product without a picker", () => {
      const single = product({ title: "§title", options: [], variants: [variant("only", {})] });
      expect(view({ product: single })).not.toContain("§productChoice.");
    });

    it("links the option guide next to the pickers when the page gives one, and only on a product with options", () => {
      const guide = { href: "/uk/size-guide", label: "§guide" };
      const html = view({ optionGuide: guide });
      expect(html).toMatch(
        /id="product-chosen"[^>]*>§productChoice\.selected<\/p><a [^>]*href="\/uk\/size-guide"[^>]*>§guide<\/a>/,
      );
      expect(view()).not.toContain("size-guide");
      const single = product({ title: "§title", options: [], variants: [variant("only", {})] });
      expect(view({ product: single, optionGuide: guide })).not.toContain("size-guide");
    });
  });

  it("has no hardcoded text", () => {
    const html = withoutMoney(view());
    expect(leftoverText(html)).toBe("");
    // An empty alt is the decorative thumbnail inside a labelled button; every other text attribute is a message.
    for (const value of textAttributes(html).filter((text) => text !== "")) {
      expect(value.startsWith("§"), value).toBe(true);
    }
  });

  it("works with the real Ukrainian messages for every key it uses", () => {
    const real = createTranslator(uk, "uk");
    expect(() =>
      renderToStaticMarkup(
        <ProductPurchaseView
          product={multi}
          gallery={gallery}
          exponent={2}
          locale="uk"
          t={real}
          brand={null}
          onAddToCart={added}
        />,
      ),
    ).not.toThrow();
  });
});

describe("ProductDetails", () => {
  it("renders the description as escaped text with its line breaks, never as HTML", () => {
    const html = renderToStaticMarkup(
      <ProductDetails
        t={t}
        description={'First line\n<img src=x onerror="alert(1)"><script>alert(2)</script>'}
        attributes={[]}
      />,
    );
    expect(html).toContain("whitespace-pre-line");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
  });

  it("lists the attributes as a definition list under an h2", () => {
    const html = renderToStaticMarkup(
      <ProductDetails
        t={t}
        description={null}
        attributes={[{ code: "a", name: "§name-a", text: "§value-a" }]}
      />,
    );
    expect(html).toContain("<dl");
    expect(html).toContain("<dt");
    expect(html).toContain("§name-a");
    expect(html).toContain("§value-a");
    expect(html.match(/<h2[ >]/g)).toHaveLength(1);
    expect(html).not.toContain("§product.description.title");
  });

  it("shows only the specifications with the SKU row for a product without description or attributes", () => {
    for (const description of [null, "  "]) {
      const html = renderToStaticMarkup(
        <ProductDetails t={t} description={description} attributes={[]} />,
      );
      expect(html).not.toContain("§product.description.title");
      expect(html).toContain("§product.attributes.title");
      expect(html.match(/<dt[ >]/g)).toHaveLength(1);
      expect(html).toContain("§product.sku.label");
    }
  });

  it("puts each section in an open details element with its h2 in the summary (works without a script)", () => {
    const html = renderToStaticMarkup(
      <ProductDetails
        t={t}
        description="§d"
        attributes={[{ code: "a", name: "§n", text: "§v" }]}
      />,
    );
    expect(html.match(/<details open=""/g)).toHaveLength(2);
    expect(html).toMatch(/<summary[^>]*><h2 id="product-description-title"/);
    expect(html).toMatch(/<summary[^>]*><h2 id="product-attributes-title"/);
  });
});

describe("JsonLd", () => {
  it("renders an application/ld+json script that parses back to the data and cannot be closed early", () => {
    const evil = '</script><script>alert("x")</script>';
    const html = renderToStaticMarkup(<JsonLd data={{ "@type": "Product", name: evil }} />);
    expect(html.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const body = html.slice(html.indexOf(">") + 1, html.lastIndexOf("</script>"));
    expect(JSON.parse(body)).toEqual({ "@type": "Product", name: evil });
  });
});
