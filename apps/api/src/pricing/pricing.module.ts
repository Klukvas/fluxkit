import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { DISCOUNT_USAGE } from "@fluxkit/api-kit";
import type pg from "pg";
import { PG_POOL } from "../database/database.module.js";
import { DiscountEvaluator } from "./discount-evaluator.js";
import { DiscountEvents } from "./discount-events.js";
import { DiscountSnapshotWriter } from "./discount-snapshot.writer.js";
import { createDiscountUsageReader } from "./discount-usage.reader.js";
import { OrderDiscountsRepository } from "./order-discounts.repository.js";
import { PriceAdjusterRegistry } from "./price-adjuster.registry.js";

/**
 * The host side of pricing (discounts plan 4 and 4.1): the price adjuster registry of the loaded features, the one
 * evaluation of a discount selection (`DiscountEvaluator`), the one discount snapshot writer, the discount outbox events
 * (`DiscountEvents`) and the public
 * `DISCOUNT_USAGE` reader of the API kit (a feature's admin limit edits). Global so the cart, the checkout and the
 * features use them without importing this module. Imports no feature; the transaction-bound ports
 * (`withAdjusterContext`) are plain functions, created per evaluation.
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [
    PriceAdjusterRegistry,
    OrderDiscountsRepository,
    DiscountSnapshotWriter,
    DiscountEvaluator,
    DiscountEvents,
    {
      provide: DISCOUNT_USAGE,
      useFactory: (pool: pg.Pool) => createDiscountUsageReader(pool),
      inject: [PG_POOL],
    },
  ],
  exports: [
    PriceAdjusterRegistry,
    DiscountSnapshotWriter,
    DiscountEvaluator,
    DiscountEvents,
    DISCOUNT_USAGE,
  ],
})
export class PricingModule {}
