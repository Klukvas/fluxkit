/// <reference types="vitest/node" />

// Filesystem assertions use the existing test runner's Node types; the seed package stays dependency-free at runtime.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { coffeeCatalogSeed } from "../coffee/index.js";
import { HEISENBERG_BRAND, heisenbergCatalogSeed } from "./index.js";

const seed = heisenbergCatalogSeed;
const iceProducts = seed.products.filter((product) => product.productTypeCode === "ice");

describe("heisenberg dataset", () => {
  it("replaces the demo's ice with the client's own line and keeps the other supplies", () => {
    expect(iceProducts.map((product) => product.slug).sort()).toEqual([
      "hz-ice-block",
      "hz-ice-crushed",
      "hz-ice-cube-classic",
      "hz-ice-cube-premium",
    ]);
    expect(iceProducts.every((product) => product.brandSlug === HEISENBERG_BRAND)).toBe(true);
    const others = coffeeCatalogSeed.products.filter(
      (product) => product.productTypeCode !== "ice",
    );
    expect(seed.products.length).toBe(others.length + iceProducts.length);
  });

  it("requires an ice shape on the ice type, with a value every ice product sets", () => {
    const iceType = seed.productTypes.find((type) => type.code === "ice");
    expect(iceType?.attributes).toContainEqual({
      attributeCode: "ice_shape",
      level: "product",
      isRequired: true,
    });
    const shapes = new Set(
      seed.attributes
        .find((attribute) => attribute.code === "ice_shape")
        ?.options?.map((option) => option.code),
    );
    for (const product of iceProducts) {
      expect(shapes.has(String(product.attributes.ice_shape)), product.slug).toBe(true);
    }
  });

  it("splits ice listings by weight using one allowed option per type", () => {
    const iceType = seed.productTypes.find((type) => type.code === "ice");
    expect(iceType?.splitListingOptionCode).toBe("net_weight");
    for (const type of seed.productTypes) {
      if (type.splitListingOptionCode !== undefined) {
        expect(
          type.optionCodes.filter((code) => code === type.splitListingOptionCode),
          type.code,
        ).toHaveLength(1);
      }
    }
  });

  it("preserves every other type's coffee demo split setting", () => {
    for (const type of seed.productTypes.filter((type) => type.code !== "ice")) {
      const demoType = coffeeCatalogSeed.productTypes.find((demo) => demo.code === type.code);
      expect(demoType, type.code).toBeDefined();
      expect(type.splitListingOptionCode, type.code).toBe(demoType?.splitListingOptionCode);
    }
    expect(
      seed.productTypes
        .filter((type) => type.splitListingOptionCode !== undefined)
        .map((type) => [type.code, type.splitListingOptionCode]),
    ).toEqual([
      ["demo_flavoured_syrup", "demo_flavour"],
      ["ice", "net_weight"],
    ]);
  });

  it("offers only weights the net_weight option has, each priced in positive whole kopiykas", () => {
    const weights = new Set(
      seed.options
        .find((option) => option.code === "net_weight")
        ?.values.map((value) => value.code),
    );
    for (const product of iceProducts) {
      for (const variant of product.variants) {
        expect(weights.has(variant.optionValues.net_weight ?? ""), product.slug).toBe(true);
        expect(Number.isInteger(variant.amount) && variant.amount > 0, product.slug).toBe(true);
      }
    }
  });

  it("leaves the template's coffee demo untouched", () => {
    expect(coffeeCatalogSeed.attributes.some((attribute) => attribute.code === "ice_shape")).toBe(
      false,
    );
    const demoWeights = coffeeCatalogSeed.options.find((option) => option.code === "net_weight");
    expect(demoWeights?.values.some((value) => value.code === "25kg")).toBe(false);
    const demoIceType = coffeeCatalogSeed.productTypes.find((type) => type.code === "ice");
    expect(demoIceType).toBeDefined();
    expect(demoIceType?.splitListingOptionCode).toBeUndefined();
  });

  it("uses distinct, neutral fork placeholders for each ice shape", () => {
    const images = {
      "hz-ice-cube-classic": "ice-cubes",
      "hz-ice-cube-premium": "ice-large-cubes",
      "hz-ice-crushed": "ice-crushed",
      "hz-ice-block": "ice-block",
    };
    for (const product of iceProducts) {
      expect(
        product.media.map((image) => image.file),
        product.slug,
      ).toEqual([`heisenberg/${images[product.slug as keyof typeof images]}.webp`]);
      for (const image of product.media) {
        for (const locale of ["uk", "en"]) {
          expect(image.alt[locale]?.trim().length).toBeGreaterThan(0);
          expect(image.alt[locale]).not.toMatch(/icetta|heisenberg|TODO/i);
        }
      }
    }
  });

  it("has every referenced product and banner image on disk", () => {
    const files = [
      ...seed.products.flatMap((product) => product.media.map((image) => image.file)),
      ...seed.banners.flatMap((banner) => [
        banner.image,
        ...(banner.localeImages ?? []).map((image) => image.file),
      ]),
    ];
    for (const file of files) {
      expect(existsSync(new URL(`../../assets/${file}`, import.meta.url)), file).toBe(true);
    }
  });

  it("removes the unused invented ice brand and keeps the other demo brands", () => {
    expect(seed.brands.some((brand) => brand.slug === "icetta")).toBe(false);
    expect(seed.products.some((product) => product.brandSlug === "icetta")).toBe(false);
    expect(seed.brands.filter((brand) => brand.slug !== HEISENBERG_BRAND)).toEqual(
      coffeeCatalogSeed.brands.filter((brand) => brand.slug !== "icetta"),
    );
  });

  it("leads with the ice banner and keeps the coffee-to-go and equipment banners", () => {
    const [ice, ...supplies] = seed.banners;
    expect(ice).toMatchObject({
      layout: "card",
      tone: "accent",
      link: "/c/ice",
      image: "heisenberg/banner-ice.webp",
      text: {
        uk: "Кубиковий, дроблений і блоковий лід для коктейлів і напоїв.",
        en: "Cubes, crushed and block ice for cocktails and drinks.",
      },
    });
    expect(coffeeCatalogSeed.banners.map((banner) => banner.id)).not.toContain(ice?.id);
    expect(new Set(seed.banners.map((banner) => banner.id)).size).toBe(3);
    for (const locale of ["uk", "en"]) {
      expect(ice?.title?.[locale]?.trim().length).toBeGreaterThan(0);
      expect(ice?.text?.[locale]?.trim().length).toBeGreaterThan(0);
    }
    expect(supplies).toEqual(
      coffeeCatalogSeed.banners.filter((banner) => banner.link !== "/c/coffee"),
    );
  });
});
