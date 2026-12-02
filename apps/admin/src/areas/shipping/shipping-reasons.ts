/**
 * Reasons only the shipping-method routes answer in the admin (the cash-on-delivery switch `codEnabled`, ADR 0063 §7).
 * They are in `KNOWN_REASON_CODES`, but their messages live in the lazy `shipping` file, like the orders-area ones, to keep
 * the entry chunk small; only the shipping area calls those routes (`messages.spec.ts`). Elsewhere a missing reason
 * message shows the generic error (`i18n/lazy-reason-fallback.ts`).
 */
export const SHIPPING_AREA_REASON_CODES = [
  "store_pickup",
  "carrier_no_cod",
  "currency_not_supported",
] as const;
