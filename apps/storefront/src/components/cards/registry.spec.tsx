import type { ProductSummary } from "@fluxkit/api-client";
import {
  Badge,
  PriceText,
  textStyles,
  VisuallyHidden,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import Link from "next/link";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { availabilityDisplay, canAddToCart } from "../../lib/availability";
import { allowedImageUrl } from "../../lib/image-source";
import { localizedHref } from "../../lib/locale-path";
import { formatMoney } from "../../lib/money";
import { cardDisplay, listPriceLabel, type ProductCardModel } from "../../lib/product-card-model";
import type { CardOffer } from "../../lib/search-facets";
import { summary } from "../../lib/test-fixtures";
import { CardAddButton } from "../card-add-button";
import { CardActionLabel } from "../card-action-label";
import { ProductGrid } from "../product-grid";
import { StoreImage } from "../store-image";
import { focusRing } from "../styles";
import { leftoverText, sentinelTranslator } from "../test-helpers";
import { builtInCards, cardRegistry, createCardRegistry, resolveCard } from "./registry";
import type { CardKindEntry, CardProps } from "./types";

// Independent of the UI slots a fork fills in `config/slots.tsx` (plan S1) and of the cards it registers in `cards/custom.ts`
// (plan L2): this spec checks the template's built-in cards, so both files are the template defaults here
// (`test-support/template-defaults.ts`). Where the card slots render, and that empty slots add nothing, is
// `slot-places.spec.tsx`; filled slots and the fork's own cards, the fork run (`vitest.brand-fork.config.ts`).
vi.mock("../../config/slots", () => import("../../test-support/template-defaults"));
vi.mock("./custom", () => import("../../test-support/template-defaults"));
// The add-to-cart island needs the page's providers (i18n, cart store); its own markup is `card-add-button.spec.tsx`. Here a
// stand-in shows WHERE a card puts it and with which variant and title.
vi.mock("../card-add-button", () => ({
  CardAddButton: ({ variantId, title }: { variantId: string; title: string }) => (
    <button type="button" data-add-stub={variantId}>
      {title}
    </button>
  ),
}));

const t = sentinelTranslator();
const hosts = ["cdn.example.com"];

/**
 * FROZEN copy of `components/product-card.tsx` as it was before the card registry (origin/main 094790c), test-only. The
 * registry's `grid` card must render exactly this markup for every input (plan 2026-11-08-design-changeability.md, L2: "no
 * change at defaults"). A deliberate change of the grid card updates this copy in the same PR, with its reason.
 * Changed 2026-11-13 (owner design, add to cart from a card): the purchase action at the bottom, after the price block.
 * Changed 2026-11-15 (Playful motion): tilt class and a rounded clipping frame around the hopping image.
 */
const PRODUCT_OFFER: CardOffer = { kind: "product" };
function LegacyProductCard({
  product,
  locale,
  t,
  exponent,
  imageHosts,
  brandPath,
  headingLevel: Heading,
  eager = false,
  offer = PRODUCT_OFFER,
}: {
  product: ProductSummary;
  locale: Locale;
  t: Translator;
  exponent: number;
  imageHosts: readonly string[];
  brandPath: string | null;
  headingLevel: "h2" | "h3";
  eager?: boolean;
  offer?: CardOffer;
}) {
  const shown =
    offer.kind === "product"
      ? product.availability
      : offer.kind === "matched"
        ? offer.availability
        : null;
  const availability = shown === null ? null : availabilityDisplay(shown);
  const price = offer.kind === "matched" ? offer.price : product.price;
  const path = localizedHref(locale, `/p/${encodeURIComponent(product.slug)}`);
  const linkQuery = offer.kind === "product" ? "" : offer.linkQuery;
  const href = linkQuery === "" ? path : `${path}?${linkQuery}`;
  const note =
    offer.kind === "catchingUp"
      ? t("search.card.dependsOnOption")
      : offer.kind === "matched" && offer.variantCount > 1
        ? t.plural("search.card.matchingOptions", offer.variantCount)
        : null;
  const badgeShown = availability !== null && shown !== "in_stock";
  const purchasable = shown !== null && canAddToCart(shown);
  return (
    <article className="group relative flex h-full flex-col gap-2 rounded-card border-frame border-border-card bg-background p-3 fk-card-tilt hover:shadow-raised focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring motion-reduce:transition-none">
      <div className="overflow-hidden rounded-media">
        <div className="fk-card-hop">
          <StoreImage
            src={allowedImageUrl(product.image?.url, imageHosts)}
            alt={product.image?.alt ?? product.title}
            width={480}
            height={480}
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            eager={eager}
          />
        </div>
      </div>
      {product.brand === null ? null : brandPath === null ? (
        <p className="text-sm text-muted-foreground">{product.brand.name}</p>
      ) : (
        <Link
          href={localizedHref(locale, brandPath)}
          className={`relative z-10 inline-flex min-h-6 w-fit items-center rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:pointer-events-none ${focusRing}`}
        >
          {product.brand.name}
        </Link>
      )}
      <Heading
        className={`${textStyles.cardTitle} line-clamp-4 sm:line-clamp-2`}
        title={product.title}
      >
        <Link
          href={href}
          className="after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4 focus-visible:outline-none"
        >
          {product.title}
        </Link>
      </Heading>
      <div className="mt-auto flex flex-col gap-1 pt-1">
        {note === null ? null : <p className="text-sm text-muted-foreground">{note}</p>}
        <PriceText
          price={listPriceLabel(price, exponent, locale, t)}
          priceLabel={t("product.price.label")}
        />
        {availability !== null && !badgeShown ? (
          <VisuallyHidden>{t(availability.messageKey)}</VisuallyHidden>
        ) : null}
      </div>
      <div className="flex min-h-11 flex-col">
        {!purchasable ? null : product.defaultVariantId === null ? (
          <Link
            href={href}
            className={`relative z-10 inline-flex min-h-11 w-full items-center justify-center rounded-control border-frame border-foreground bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted ${focusRing}`}
          >
            <CardActionLabel
              short={t("product.card.chooseShort")}
              full={t("product.card.chooseOptions")}
            />{" "}
            <VisuallyHidden>{product.title}</VisuallyHidden>
          </Link>
        ) : (
          <CardAddButton variantId={product.defaultVariantId} title={product.title} href={href} />
        )}
      </div>
      {availability !== null && badgeShown ? (
        <Badge
          variant={availability.variant}
          className="pointer-events-none absolute top-5 right-5 left-5 w-fit shadow-card max-sm:px-1.5 max-sm:text-xs"
        >
          {t(availability.messageKey)}
        </Badge>
      ) : null}
    </article>
  );
}

interface Case {
  name: string;
  product: ProductSummary;
  brandPath: string | null;
  offer?: CardOffer;
  eager?: boolean;
  headingLevel: "h2" | "h3";
  locale: Locale;
}

const matched = (variantCount: number, linkQuery: string): CardOffer => ({
  kind: "matched",
  price: { from: 2599, to: 3599, currency: "UAH" },
  availability: "out_of_stock",
  variantCount,
  linkQuery,
});

const CASES: Case[] = [
  {
    name: "in stock, brand link",
    product: summary("a", { title: "§a" }),
    brandPath: "/catalog?brand=demo-brand",
    headingLevel: "h2",
    locale: "uk",
  },
  {
    name: "low stock, plain brand, eager, h3, en",
    product: summary("b c", { title: "§b" }, "low_stock"),
    brandPath: null,
    eager: true,
    headingLevel: "h3",
    locale: "en",
  },
  {
    name: "out of stock, no brand, allowed image, price range",
    product: summary(
      "d",
      {
        title: "§d",
        brand: null,
        image: { url: "https://cdn.example.com/d.jpg", alt: "Alt" },
        price: { from: 1999, to: 2999, currency: "UAH" },
      },
      "out_of_stock",
    ),
    brandPath: null,
    headingLevel: "h2",
    locale: "uk",
  },
  {
    name: "image of a host that is not allowed, image without alt",
    product: summary("e", { title: "§e", image: { url: "https://example.com/e.jpg", alt: null } }),
    brandPath: "/c/lamps?brand=demo-brand",
    headingLevel: "h3",
    locale: "uk",
  },
  {
    name: "search hit with several matching variants",
    product: summary("f", { title: "§f" }),
    brandPath: "/search?f=brand%3Ademo-brand",
    offer: matched(3, "opt.color=red&opt.size=l"),
    headingLevel: "h3",
    locale: "uk",
  },
  {
    name: "search hit with one matching variant and no link query",
    product: summary("g", { title: "§g" }),
    brandPath: null,
    offer: matched(1, ""),
    headingLevel: "h3",
    locale: "en",
  },
  {
    name: "one sellable variant: added from the card",
    product: summary("i", { title: "§i", defaultVariantId: "variant-i" }),
    brandPath: null,
    headingLevel: "h2",
    locale: "uk",
  },
  {
    name: "one sellable variant, out of stock: nothing to buy",
    product: summary("j", { title: "§j", defaultVariantId: "variant-j" }, "out_of_stock"),
    brandPath: null,
    headingLevel: "h2",
    locale: "en",
  },
  {
    name: "search hit of a one-variant product",
    product: summary("k", { title: "§k", defaultVariantId: "variant-k" }),
    brandPath: null,
    offer: {
      kind: "matched",
      price: { from: 2599, to: 2599, currency: "UAH" },
      availability: "low_stock",
      variantCount: 1,
      linkQuery: "",
    },
    headingLevel: "h3",
    locale: "uk",
  },
  {
    name: "index catching up",
    product: summary("h", { title: "§h" }, "low_stock"),
    brandPath: "/catalog?brand=demo-brand",
    offer: { kind: "catchingUp", linkQuery: "opt.size=l" },
    headingLevel: "h3",
    locale: "uk",
  },
];

function caseNamed(name: string): Case {
  const found = CASES.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`No case named "${name}"`);
  return found;
}

function legacy(entry: Case): string {
  return renderToStaticMarkup(
    <LegacyProductCard
      product={entry.product}
      locale={entry.locale}
      t={t}
      exponent={2}
      imageHosts={hosts}
      brandPath={entry.brandPath}
      headingLevel={entry.headingLevel}
      eager={entry.eager}
      offer={entry.offer}
    />,
  );
}

function model(entry: Case): ProductCardModel {
  return cardDisplay({
    product: entry.product,
    locale: entry.locale,
    t,
    exponent: 2,
    imageHosts: hosts,
    brandPath: entry.brandPath,
    ...(entry.offer === undefined ? {} : { offer: entry.offer }),
  });
}

function render(kind: string, entry: Case): string {
  const { Card } = resolveCard(kind);
  return renderToStaticMarkup(
    <Card
      card={model(entry)}
      headingLevel={entry.headingLevel}
      eager={entry.eager ?? false}
      locale={entry.locale}
      t={t}
    />,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("card registry: the default grid card", () => {
  it.each(CASES)("renders exactly today's product card markup ($name)", (entry) => {
    expect(render("grid", entry)).toBe(legacy(entry));
  });
  it.each(["in stock, brand link", "out of stock, no brand, allowed image, price range"])(
    "clips only the hopping image or placeholder (%s)",
    (name) => {
      const html = render("grid", caseNamed(name));
      expect(html).toMatch(/<div class="overflow-hidden rounded-media"><div class="fk-card-hop">/);
      const article = html.match(/<article class="([^"]+)"/)?.[1]?.split(" ");
      expect(article).toContain("fk-card-tilt");
      expect(article).toContain("focus-within:outline-ring");
      expect(article).not.toContain("transition-shadow");
      expect(article).not.toContain("overflow-hidden");
    },
  );

  it("lays the grid out in today's columns and loads the first row eagerly", () => {
    const products = Array.from({ length: 6 }, (_, i) => summary(`p${i}`, { title: `§p${i}` }));
    const html = renderToStaticMarkup(
      <ProductGrid
        products={products}
        locale="uk"
        t={t}
        exponent={2}
        imageHosts={hosts}
        headingLevel="h2"
        brandPathFor={(slug) => `/catalog?brand=${slug}`}
        label="§list"
      />,
    );
    const items = products.map((product) =>
      legacy({
        name: product.slug,
        product,
        brandPath: "/catalog?brand=demo-brand",
        headingLevel: "h2",
        locale: "uk",
      }),
    );
    expect(html).toBe(
      `<ul aria-label="§list" class="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">${items
        .map((item) => `<li>${item}</li>`)
        .join("")}</ul>`,
    );
  });
});

describe("card registry: kinds", () => {
  it("ships the grid and list kinds", () => {
    expect(Object.keys(builtInCards).sort()).toEqual(["grid", "list"]);
    expect(Object.keys(cardRegistry)).toEqual(expect.arrayContaining(["grid", "list"]));
  });

  it("uses a kind a fork registers, and lets a fork override a built-in kind", () => {
    const Compact = ({ card }: CardProps) => <p data-compact>{card.title}</p>;
    const compact: CardKindEntry = { Card: Compact, listClassName: "grid", maxEagerImages: 1 };
    const registry = createCardRegistry({ compact, grid: compact });
    expect(resolveCard("compact", registry)).toBe(compact);
    expect(resolveCard("grid", registry)).toBe(compact);
    expect(resolveCard("list", registry)).toBe(builtInCards.list);
  });

  it("falls back to the grid card for an unknown kind, and says so loudly (never silently)", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(resolveCard("carousel")).toBe(cardRegistry.grid);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toMatch(/Unknown product card kind "carousel"/);
  });
});

describe("the list card", () => {
  const entry = CASES[0] as Case;

  it("shows the title link to the product, the brand link, the price, the availability and the choose link, with translated text only", () => {
    const html = render("list", entry);
    expect(html.match(/<article[ >]/g)).toHaveLength(1);
    expect(html.match(/<h2[ >]/g)).toHaveLength(1);
    expect(html).toMatch(/<h2[^>]*class="[^"]* line-clamp-3 sm:line-clamp-2"/);
    expect(html).toContain('href="/uk/p/a"');
    expect(html).toContain('href="/uk/catalog?brand=demo-brand"');
    expect(html).toContain("§product.price.label");
    expect(html).toContain("§availability.in_stock");
    // The image is named by the title (no image alt): the placeholder carries it.
    expect(html).toContain('aria-label="§a"');
    expect(
      leftoverText(html.replace(formatMoney({ amount: 1999, currency: "UAH" }, 2, "uk"), "")),
    ).toBe("");
  });

  it("badges an exception (low stock) and writes a search hit's note and link", () => {
    const lowStock = render("list", CASES[1] as Case);
    expect(lowStock).toMatch(/<span class="[^"]*">§availability\.low_stock<\/span>/);
    expect(lowStock).not.toContain('<span class="sr-only">§availability.low_stock');
    const catchingUp = render("list", caseNamed("index catching up"));
    expect(catchingUp).toContain("§search.card.dependsOnOption");
    expect(catchingUp).toContain('href="/uk/p/h?opt.size=l"');
    expect(catchingUp).not.toContain("§availability");
  });

  it("is laid out one card per row, with at most two eager images", () => {
    const products = Array.from({ length: 4 }, (_, i) =>
      summary(`p${i}`, {
        title: `§p${i}`,
        image: { url: `https://cdn.example.com/p${i}.jpg`, alt: null },
      }),
    );
    const html = renderToStaticMarkup(
      <ProductGrid
        products={products}
        kind="list"
        locale="uk"
        t={t}
        exponent={2}
        imageHosts={["cdn.example.com"]}
        headingLevel="h2"
        brandPathFor={(slug) => `/catalog?brand=${slug}`}
        label="§list"
      />,
    );
    expect(html).toContain('<ul aria-label="§list" class="grid grid-cols-1 gap-4">');
    expect(html.match(/<li[ >]/g)).toHaveLength(4);
    expect(html.match(/loading="eager"/g)).toHaveLength(2);
    expect(html.match(/loading="lazy"/g)).toHaveLength(2);
  });
});

describe.each(["grid", "list"])("the purchase action of the %s card", (kind) => {
  /** The markup after the title link: the action is never inside the product link. */
  const afterTitleLink = (html: string): string => html.slice(html.indexOf("</a></h"));

  it("adds a one-variant product from the card, with its variant id, outside the product link", () => {
    const html = render(kind, caseNamed("one sellable variant: added from the card"));
    expect(html.match(/data-add-stub="variant-i"/g)).toHaveLength(1);
    expect(afterTitleLink(html)).toContain('data-add-stub="variant-i"');
    expect(html).not.toContain("§product.card.chooseOptions");
  });

  it("links a product with several variants to its page to choose, named with the title, above the link layer", () => {
    const html = render(kind, CASES[0] as Case);
    expect(html).not.toContain("data-add-stub");
    const choose = afterTitleLink(html);
    expect(choose).toMatch(
      /<a class="relative z-10 [^"]*min-h-11[^"]*" href="\/uk\/p\/a"><span class="min-w-0 truncate"><span class="sm:hidden">§product\.card\.chooseShort<\/span><span class="max-sm:hidden">§product\.card\.chooseOptions<\/span><\/span> <span class="sr-only">§a<\/span><\/a>/,
    );
  });

  it("offers nothing to buy when the shown availability is out of stock or not known yet", () => {
    for (const name of [
      "one sellable variant, out of stock: nothing to buy",
      "out of stock, no brand, allowed image, price range",
      "search hit with several matching variants",
      "index catching up",
    ]) {
      const html = render(kind, caseNamed(name));
      expect(html, name).not.toContain("data-add-stub");
      expect(html, name).not.toContain("§product.card.chooseOptions");
    }
  });
});
