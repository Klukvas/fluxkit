import type { LazyFile } from "../../messages";
import { featureMessageFile } from "../manifest";
import { CouponDetailPage, CouponNewPage } from "./coupon-editor-pages";
import { CouponListPage } from "./coupon-list-page";
import { CouponReportPage } from "./coupon-report-page";

/**
 * The coupons' screens, one lazy chunk (loaded by the manifest's routes, never by the entry). They reuse the catalog
 * dictionaries' form parts, pager, notices and category tree, and the orders' status names, so they load those areas'
 * messages too, plus their own.
 */
export const MESSAGE_FILES: readonly LazyFile[] = [
  "catalog-dictionaries",
  "orders",
  featureMessageFile("coupons"),
];

/** `/features/coupons`: the coupons. */
export { CouponListPage };
/** `/features/coupons/new`: a new (inactive) coupon. */
export { CouponNewPage };
/** `/features/coupons/report`: placements, uses and savings by coupon and currency in a period. */
export { CouponReportPage };
/** `/features/coupons/:id`: edit, activate, deactivate or delete one coupon, and its uses. */
export { CouponDetailPage };
