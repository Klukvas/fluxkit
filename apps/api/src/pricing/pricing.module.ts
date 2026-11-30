import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { DiscountSnapshotWriter } from "./discount-snapshot.writer.js";
import { OrderDiscountsRepository } from "./order-discounts.repository.js";
import { PriceAdjusterRegistry } from "./price-adjuster.registry.js";

/**
 * The host side of pricing (discounts plan 4 and 4.1): the price adjuster registry of the loaded features and the one
 * discount snapshot writer. Global so the cart and the checkout use them without importing this module. Imports no
 * feature; the transaction-bound ports (`withAdjusterContext`) are plain functions, created per evaluation.
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [PriceAdjusterRegistry, OrderDiscountsRepository, DiscountSnapshotWriter],
  exports: [PriceAdjusterRegistry, DiscountSnapshotWriter],
})
export class PricingModule {}
