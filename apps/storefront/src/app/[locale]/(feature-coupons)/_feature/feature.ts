/**
 * The storefront slice of the optional `coupons` feature (discounts plan 4.1 and 11, PR 4; API `packages/features/coupons`,
 * routes `docs/api/features-coupons.md`). CONTROL-ONLY: no layout, no page, no link, nothing in the sitemap; the promo code
 * field at the cart and checkout mounts (`controls.tsx`, loaded only while the feature is enabled). Loaded on every page
 * through the registry, so it imports only types and its messages.
 */
import type { StorefrontFeature } from "../../../../features/types";
import en from "./messages/en.json";
import uk from "./messages/uk.json";

export const feature: StorefrontFeature = {
  name: "coupons",
  controls: ["cart.code", "checkout.code"],
  messages: { uk, en },
};
