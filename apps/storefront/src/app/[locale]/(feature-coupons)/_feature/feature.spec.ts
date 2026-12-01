import { readFileSync } from "node:fs";
import { join } from "node:path";
import { locales } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { featureRegistryProblems, registeredFeatures } from "../../../../features/registry";
import { controls } from "./controls";
import { feature } from "./feature";

describe("the coupons slice's manifest (control-only, discounts plan 4.1)", () => {
  it("is registered with no page, controls on disk, and passes the registry's checks", () => {
    const entry = registeredFeatures.find((registered) => registered.folder === "coupons");
    expect(entry?.segments).toEqual([]);
    expect(entry?.hasControls).toBe(true);
    expect(entry?.feature).toBe(feature);
    expect(featureRegistryProblems(registeredFeatures)).toEqual([]);
  });

  it("supplies the promo code field at the cart and the checkout, and no link, page or sitemap entry", () => {
    expect(feature.controls).toEqual(["cart.code", "checkout.code"]);
    expect(Object.keys(controls).sort()).toEqual(["cart.code", "checkout.code"]);
    expect(feature.navigation).toBeUndefined();
    expect(feature.sitemap).toBeUndefined();
  });

  it("has the same non-empty keys in uk and en, equal to its message files", () => {
    const keys = locales.map((locale) => Object.keys(feature.messages[locale]).sort());
    for (const set of keys) expect(set).toEqual(keys[0]);
    for (const locale of locales) {
      const file = join(import.meta.dirname, "messages", `${locale}.json`);
      expect(feature.messages[locale]).toEqual(JSON.parse(readFileSync(file, "utf8")));
      for (const [key, value] of Object.entries(feature.messages[locale])) {
        expect(key.startsWith("features.coupons."), key).toBe(true);
        expect(value.trim(), key).not.toBe("");
      }
    }
  });
});
