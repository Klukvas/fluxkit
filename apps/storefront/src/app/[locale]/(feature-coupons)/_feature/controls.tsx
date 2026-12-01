"use client";

/**
 * The coupons slice's controls (discounts plan 4.1): the promo code field at the cart and the checkout. Imported only by the
 * generated `features/controls.generated.tsx`, lazily, while the feature is enabled.
 */
import type { FeatureControls } from "../../../../features/control-types";
import { CodeControl } from "./code-control";

export const controls: FeatureControls = {
  "cart.code": CodeControl,
  "checkout.code": CodeControl,
};
