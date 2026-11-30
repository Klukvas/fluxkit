import { Module } from "@nestjs/common";
import { CouponsPriceAdjuster } from "./coupons.adjuster.js";
import { StoreCouponController } from "./store-coupon.controller.js";

/*
 * The coupons feature (flag `coupons` in FEATURES_ENABLED, off by default; plan docs/plans/2026-11-27-discounts.md,
 * README.md). The API imports this entry only when the flag is on; it reaches the API through `@fluxkit/api-kit` (the
 * price adjuster, the transaction read port, the cart extension port, problems) and core only. The adjuster is declared
 * directly here: the API's registry refuses one in a submodule.
 */
@Module({
  controllers: [StoreCouponController],
  providers: [CouponsPriceAdjuster],
})
export class CouponsFeatureModule {}

export const featureModule = CouponsFeatureModule;

export { personalDataInventory } from "./inventory.js";
