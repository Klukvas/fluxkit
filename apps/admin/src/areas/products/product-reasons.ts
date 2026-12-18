/**
 * Reasons only the product and variant writes answer in the admin (a stale `expectedUpdatedAt`, catalog review finding
 * C5). They are in `KNOWN_REASON_CODES`, but their messages live in the lazy `products` file to keep the entry chunk
 * small (budget of `build-output.spec.ts`); only the products area calls those writes (`messages.spec.ts`). Elsewhere a
 * missing reason message shows the generic error (`i18n/lazy-reason-fallback.ts`).
 */
export const PRODUCT_AREA_REASON_CODES = ["product_stale", "variant_stale"] as const;
