/**
 * The named places where an enabled feature's storefront control renders (discounts plan 4.1, "Storefront control registry";
 * contract `docs/contracts/slots.md`, "Feature control mounts"). Pure data: the manifest (server) names the mounts its slice
 * supplies, the host (`features/controls.tsx`, client) renders them. A new mount is a contract change (minor, additive).
 */
export const FEATURE_CONTROL_MOUNTS = [
  /** The cart page's summary, under the totals: one code for the cart (the promo code field). */
  "cart.code",
  /** The checkout summary, under the totals, OUTSIDE the checkout form (a control never nests a form in it). */
  "checkout.code",
] as const;

export type FeatureControlMount = (typeof FEATURE_CONTROL_MOUNTS)[number];

export function isFeatureControlMount(value: unknown): value is FeatureControlMount {
  return (FEATURE_CONTROL_MOUNTS as readonly unknown[]).includes(value);
}
