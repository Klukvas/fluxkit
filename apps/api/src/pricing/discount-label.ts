import en from "./messages/en.json" with { type: "json" };
import uk from "./messages/uk.json" with { type: "json" };

/*
 * The label of an order's discount adjustment, one text per locale (`order_adjustment.label`), like the shipping
 * adjustment's method title. The texts live in the flat catalogs next to this file; no user-facing text in TypeScript.
 */

const CATALOGS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  uk,
  en,
});

const KEY = "discount.adjustment.label";

/** `{uk: "Промокод SPRING10", en: "Promo code SPRING10"}`: every catalog's text with the normalized code. */
export function discountAdjustmentLabel(code: string): Readonly<Record<string, string>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(CATALOGS).map(([locale, catalog]) => {
        const template = catalog[KEY];
        if (template === undefined) {
          throw new Error(`The ${locale} catalog has no ${KEY}`);
        }
        return [locale, template.replace("{code}", code)];
      }),
    ),
  );
}
