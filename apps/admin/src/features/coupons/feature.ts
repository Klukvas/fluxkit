import type { AdminFeatureManifest, FeaturePage } from "../manifest";
import { COUPON_PATHS } from "./coupon-route-paths";

/*
 * The coupons' admin manifest (feature `coupons`, docs/plans/2026-11-27-discounts.md sections 9 and 11, PR 5; API
 * `docs/api/features-coupons.md`). Found by `features/registry.ts`; nothing else imports this folder. Reading is
 * `orders.read`, managing `discounts.manage` (owner answer 3A). Removing the feature deletes this folder with the package
 * `packages/features/coupons/` and the storefront slice (`packages/features/coupons/README.md`).
 */

function page(pick: (module: typeof import("./pages")) => FeaturePage["Component"]) {
  return (): Promise<FeaturePage> =>
    import("./pages").then((module) => ({
      Component: pick(module),
      messageFiles: module.MESSAGE_FILES,
    }));
}

export const feature: AdminFeatureManifest = {
  name: "coupons",
  routes: [
    {
      id: "feature.coupons.list",
      path: COUPON_PATHS.list,
      permission: "orders.read",
      titleKey: "features.coupons.page.list.title",
      load: page((module) => module.CouponListPage),
    },
    {
      id: "feature.coupons.new",
      path: COUPON_PATHS.create,
      permission: "discounts.manage",
      titleKey: "features.coupons.page.new.title",
      load: page((module) => module.CouponNewPage),
    },
    {
      id: "feature.coupons.report",
      path: COUPON_PATHS.report,
      permission: "orders.read",
      titleKey: "features.coupons.page.report.title",
      load: page((module) => module.CouponReportPage),
    },
    {
      id: "feature.coupons.detail",
      path: COUPON_PATHS.detail,
      permission: "orders.read",
      titleKey: "features.coupons.page.detail.title",
      load: page((module) => module.CouponDetailPage),
    },
  ],
  navigation: { group: "sales", labelKey: "features.coupons.nav", routeId: "feature.coupons.list" },
  messages: {
    uk: () => import("./messages/uk.json").then((module) => module.default),
    en: () => import("./messages/en.json").then((module) => module.default),
  },
  // The order detail's Discount panel links a `coupons` snapshot to its coupon (`features/discount-sources.ts`).
  discountSources: [
    {
      source: "coupons",
      routeId: "feature.coupons.detail",
      labelKey: "features.coupons.orderLink",
    },
  ],
};
