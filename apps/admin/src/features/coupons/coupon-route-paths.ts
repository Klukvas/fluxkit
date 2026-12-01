/**
 * The coupons' screens, relative to the SPA's base path (a feature's paths start with `/features/<name>`). A module of its
 * own without imports: the manifest (in the entry chunk) needs nothing else of the slice.
 */
export const COUPON_PATHS = {
  list: "/features/coupons",
  create: "/features/coupons/new",
  report: "/features/coupons/report",
  detail: "/features/coupons/:id",
} as const;
