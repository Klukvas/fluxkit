import { Module } from "@nestjs/common";
import { AdminCouponsController } from "./admin-coupons.controller.js";
import { AdminCouponsService } from "./admin-coupons.service.js";
import { CouponHistoryService } from "./coupon-history.service.js";
import { CouponRepository } from "./coupon.repository.js";
import { CouponsPriceAdjuster } from "./coupons.adjuster.js";
import { StoreCouponController } from "./store-coupon.controller.js";

/*
 * The coupons feature (flag `coupons` in FEATURES_ENABLED, off by default; plan docs/plans/2026-11-27-discounts.md,
 * README.md). The API imports this entry only when the flag is on; it reaches the API through `@fluxkit/api-kit` (the
 * price adjuster, the transaction read port, the cart extension port, the admin controller and permissions, the feature
 * database, the discount usage, targets and history ports, problems) and core only. The adjuster is declared
 * directly here: the API's registry refuses one in a submodule.
 */
@Module({
  controllers: [StoreCouponController, AdminCouponsController],
  providers: [CouponsPriceAdjuster, CouponRepository, AdminCouponsService, CouponHistoryService],
})
export class CouponsFeatureModule {}

export const featureModule = CouponsFeatureModule;

export { personalDataInventory } from "./inventory.js";
