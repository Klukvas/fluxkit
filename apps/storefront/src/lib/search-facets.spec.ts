import type { SearchFacet, SearchFacetValue, SearchMatch } from "@fluxkit/api-client";
import { describe, expect, it } from "vitest";
import { sentinelTranslator } from "../components/test-helpers";
import { summary } from "./test-fixtures";
import {
  describeFormFailure,
  facetTitle,
  facetValueLabel,
  cardOffer,
  localeDecimal,
  priceBoxHints,
  selectedFilters,
  sortChoices,
} from "./search-facets";
import type { SearchQuery } from "./search-query";

const t = sentinelTranslator();

function facet(overrides: Partial<SearchFacet>): SearchFacet {
  return {
    key: "brand",
    kind: "slug",
    level: "product",
    label: null,
    counted: true,
    values: [],
    range: null,
    ...overrides,
  };
}

function value(overrides: Partial<SearchFacetValue>): SearchFacetValue {
  return { code: "acme", label: "Acme", count: 3, selected: false, ...overrides };
}

const empty: SearchQuery = { q: "", facets: [], price: null, sort: null, page: 1 };

describe("facetTitle", () => {
  it("uses the API's name for an option or attribute, and the shop's words for brand, category and availability", () => {
    expect(facetTitle(t, facet({ key: "opt.size", label: "Size" }))).toBe("Size");
    expect(facetTitle(t, facet({ key: "brand" }))).toBe("§search.facet.brand");
    expect(facetTitle(t, facet({ key: "category" }))).toBe("§search.facet.category");
    expect(facetTitle(t, facet({ key: "inStock" }))).toBe("§search.facet.inStock");
  });

  it("falls back to the key for a facet with neither a name nor a known key, never to nothing", () => {
    expect(facetTitle(t, facet({ key: "attr.weird", label: null }))).toBe("attr.weird");
  });
});

describe("facetValueLabel", () => {
  it("shows the API's label", () => {
    expect(facetValueLabel(t, facet({}), value({ label: "Acme Co" }))).toBe("Acme Co");
  });

  it("words true and false itself: in stock, out of stock, yes and no", () => {
    const stock = facet({ key: "inStock", kind: "boolean", level: "variant" });
    expect(facetValueLabel(t, stock, value({ code: "true", label: null }))).toBe(
      "§search.facet.inStock.true",
    );
    expect(facetValueLabel(t, stock, value({ code: "false", label: null }))).toBe(
      "§search.facet.inStock.false",
    );
    const flag = facet({ key: "attr.waterproof", kind: "boolean" });
    expect(facetValueLabel(t, flag, value({ code: "true", label: null }))).toBe(
      "§search.facet.true",
    );
    expect(facetValueLabel(t, flag, value({ code: "false", label: null }))).toBe(
      "§search.facet.false",
    );
  });

  it("shows the code when the API gave no label for anything else", () => {
    expect(facetValueLabel(t, facet({ kind: "code" }), value({ code: "m", label: null }))).toBe(
      "m",
    );
  });
});

describe("sortChoices", () => {
  it("offers relevance only with words, and marks the one in force (the API's default when none is chosen)", () => {
    expect(sortChoices({ ...empty, q: "x" })).toEqual({
      options: ["relevance", "newest", "price_asc", "price_desc"],
      selected: "relevance",
    });
    expect(sortChoices(empty)).toEqual({
      options: ["newest", "price_asc", "price_desc"],
      selected: "newest",
    });
    expect(sortChoices({ ...empty, q: "x", sort: "price_desc" }).selected).toBe("price_desc");
  });
});

describe("selectedFilters", () => {
  const facets = [
    facet({
      key: "brand",
      values: [
        value({ code: "acme", label: "Acme", selected: true }),
        value({ code: "zeta", label: "Zeta" }),
      ],
    }),
    facet({
      key: "inStock",
      kind: "boolean",
      level: "variant",
      counted: false,
      values: [value({ code: "true", label: null, count: null, selected: true })],
    }),
    facet({ key: "attr.length", kind: "range", label: "Length", range: { min: 1, max: 9 } }),
  ];

  it("lists every chosen value, a chosen range and the price, each with the address that removes it", () => {
    const query: SearchQuery = {
      q: "lamp",
      facets: ["brand:acme", "inStock:true", "attr.length:2..5"],
      price: { min: 1000, max: null },
      sort: "newest",
      page: 3,
    };
    const filters = selectedFilters({ query, facets, t, currency: "UAH", exponent: 2 });
    expect(filters.map((filter) => filter.label)).toEqual([
      "§search.facet.brand: Acme",
      "§search.facet.inStock: §search.facet.inStock.true",
      "Length: 2–5",
      "§search.facet.price: §search.facet.min 10",
    ]);
    expect(filters.map((filter) => filter.remove)).toEqual([
      { ...query, facets: ["inStock:true", "attr.length:2..5"], page: 1 },
      { ...query, facets: ["brand:acme", "attr.length:2..5"], page: 1 },
      { ...query, facets: ["brand:acme", "inStock:true"], page: 1 },
      { ...query, price: null, page: 1 },
    ]);
  });

  const unselected = facets.map((entry) => ({
    ...entry,
    values: entry.values.map((entry2) => ({ ...entry2, selected: false })),
  }));

  it("lists nothing when nothing is chosen", () => {
    expect(
      selectedFilters({ query: empty, facets: unselected, t, currency: "UAH", exponent: 2 }),
    ).toEqual([]);
  });

  it("writes open ends of a range and of the price in words", () => {
    const filters = selectedFilters({
      query: { ...empty, facets: ["attr.length:..5"], price: { min: null, max: 250 } },
      facets: unselected,
      t,
      currency: "UAH",
      exponent: 2,
    });
    expect(filters.map((filter) => filter.label)).toEqual([
      "Length: §search.facet.max 5",
      "§search.facet.price: §search.facet.max 2.5",
    ]);
  });
});

describe("selectedFilters keys (review F6)", () => {
  it("keys each chip by its facet key and value, so two facets with the same title and value label never share a key", () => {
    // A client catalog may have an option and an attribute that are both called "Color" with a value "Black".
    const twins = [
      facet({
        key: "opt.color",
        kind: "code",
        label: "Color",
        values: [value({ code: "black", label: "Black", selected: true })],
      }),
      facet({
        key: "attr.color",
        kind: "code",
        label: "Color",
        values: [value({ code: "black", label: "Black", selected: true })],
      }),
      facet({ key: "attr.size_a", kind: "range", label: "Size", range: { min: 1, max: 9 } }),
      facet({ key: "attr.size_b", kind: "range", label: "Size", range: { min: 1, max: 9 } }),
    ];
    const filters = selectedFilters({
      query: {
        ...empty,
        facets: ["opt.color:black", "attr.color:black", "attr.size_a:1..2", "attr.size_b:1..2"],
        price: { min: 100, max: null },
      },
      facets: twins,
      t,
      currency: "UAH",
      exponent: 2,
    });
    expect(filters.map((filter) => filter.label)).toEqual([
      "Color: Black",
      "Color: Black",
      "Size: 1–2",
      "Size: 1–2",
      "§search.facet.price: §search.facet.min 1",
    ]);
    expect(filters.map((filter) => filter.key)).toEqual([
      "opt.color:black",
      "attr.color:black",
      "attr.size_a",
      "attr.size_b",
      "price",
    ]);
  });
});

describe("describeFormFailure", () => {
  it("names the message and the box for each way the filter form can be wrong", () => {
    expect(describeFormFailure("price_min")).toEqual({
      messageKey: "searchForm.error.priceMin",
      field: "priceMin",
    });
    expect(describeFormFailure("price_max")).toEqual({
      messageKey: "searchForm.error.priceMax",
      field: "priceMax",
    });
    expect(describeFormFailure("price_order")).toEqual({
      messageKey: "searchForm.error.priceOrder",
      field: "priceMin",
    });
    expect(describeFormFailure("range:attr.length")).toEqual({
      messageKey: "searchForm.error.range",
      field: "rmin.attr.length",
    });
  });

  it("has a general message for anything else", () => {
    expect(describeFormFailure("facet")).toEqual({
      messageKey: "searchForm.error.title",
      field: null,
    });
  });
});

describe("priceBoxHints", () => {
  it("gives the placeholders of the price boxes from the result's range", () => {
    expect(priceBoxHints({ min: 1250, max: 99000 }, 2)).toEqual({ min: "12.5", max: "990" });
    expect(priceBoxHints(null, 2)).toEqual({ min: "", max: "" });
  });
});

describe("cardOffer: what a card shows from the item's match (PR 214 `match`, plan 2026-11-03)", () => {
  const base = summary("lamp", { price: { from: 1000, to: 5000, currency: "UAH" } }, "in_stock");
  const match = (overrides: Partial<SearchMatch> = {}): SearchMatch => ({
    variantId: "v-red-l",
    variantCount: 1,
    price: { from: 3000, to: 3000, currency: "UAH" },
    availability: "low_stock",
    optionValues: [
      { optionCode: "color", valueCode: "red" },
      { optionCode: "size", valueCode: "l" },
    ],
    ...overrides,
  });
  const noFilters = { facets: [], price: null };

  it("is the product's own card when the item has no match (no variant-level selection, or the SQL fallback)", () => {
    expect(cardOffer(base, noFilters)).toEqual({ kind: "product" });
    // Filters in the address change nothing: the SQL fallback's items never carry `match` (its notice says so).
    expect(cardOffer(base, { facets: ["opt.color:red"], price: null })).toEqual({
      kind: "product",
    });
  });

  it("takes price, availability, count and link from the match, never from the product", () => {
    // PR 213 review M1: the product is in stock, the representative low stock: the card says low stock.
    expect(cardOffer({ ...base, match: match() }, noFilters)).toEqual({
      kind: "matched",
      price: { from: 3000, to: 3000, currency: "UAH" },
      availability: "low_stock",
      variantCount: 1,
      linkQuery: "opt.color=red&opt.size=l",
    });
  });

  it("links the representative's values, also when the address chose several values of an option", () => {
    const offer = cardOffer(
      {
        ...base,
        match: match({ variantCount: 3, price: { from: 3000, to: 4500, currency: "UAH" } }),
      },
      { facets: ["opt.color:red", "opt.color:blue"], price: null },
    );
    expect(offer).toMatchObject({
      kind: "matched",
      variantCount: 3,
      linkQuery: "opt.color=red&opt.size=l",
    });
  });

  it("encodes the codes, and links nothing for a product without options", () => {
    expect(
      cardOffer(
        { ...base, match: match({ optionValues: [{ optionCode: "fit", valueCode: "a&b" }] }) },
        noFilters,
      ),
    ).toMatchObject({ linkQuery: "opt.fit=a%26b" });
    expect(cardOffer({ ...base, match: match({ optionValues: [] }) }, noFilters)).toMatchObject({
      linkQuery: "",
    });
  });

  it("falls back to the neutral note while the index is behind (match null), linking the options the address pins", () => {
    expect(
      cardOffer(
        { ...base, match: null },
        { facets: ["opt.color:red", "opt.color:blue", "opt.size:l", "inStock:false"], price: null },
      ),
    ).toEqual({ kind: "catchingUp", linkQuery: "opt.size=l" });
    expect(
      cardOffer({ ...base, match: null }, { facets: [], price: { min: 1, max: null } }),
    ).toEqual({ kind: "catchingUp", linkQuery: "" });
  });
});

it("keeps a group-local match separate from the group's add authority", () => {
  const item = {
    ...summary("shirt", {
      listingKey: "shirt:color:red",
      listingOption: {
        optionCode: "color",
        valueCode: "red",
        optionName: "Colour",
        valueName: "Red",
      },
      defaultVariantId: null,
    }),
    match: {
      variantId: "red-m",
      variantCount: 1,
      price: { from: 100, to: 100, currency: "UAH" },
      availability: "in_stock" as const,
      optionValues: [
        { optionCode: "color", valueCode: "red" },
        { optionCode: "size", valueCode: "m" },
      ],
    },
  };
  expect(cardOffer(item, { facets: ["opt.size:m"], price: null })).toMatchObject({
    kind: "matched",
    linkQuery: "opt.color=red&opt.size=m",
    variantCount: 1,
  });
  expect(item.defaultVariantId).toBeNull();
});

describe("localeDecimal", () => {
  it("writes a placeholder's decimal with the locale's separator and no grouping (UX plan 2026-12-09, lane D)", () => {
    expect(localeDecimal("19.99", "uk")).toBe("19,99");
    expect(localeDecimal("19.99", "en")).toBe("19.99");
    expect(localeDecimal("2500", "uk")).toBe("2500");
    expect(localeDecimal("12500.5", "uk")).toBe("12500,5");
    expect(localeDecimal("", "uk")).toBe("");
  });
});
