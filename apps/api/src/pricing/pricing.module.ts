import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import {
  DISCOUNT_ADMIN_WRITES,
  DISCOUNT_HISTORY,
  DISCOUNT_TARGETS,
  DISCOUNT_USAGE,
} from "@fluxkit/api-kit";
import type pg from "pg";
import { DRIZZLE, PG_POOL, type Database } from "../database/database.module.js";
import { createDiscountAdminWrites } from "./discount-admin-writes.js";
import { DiscountEvaluator } from "./discount-evaluator.js";
import { DiscountEvents } from "./discount-events.js";
import { createDiscountHistoryReader } from "./discount-history.reader.js";
import { DiscountSnapshotWriter } from "./discount-snapshot.writer.js";
import { createDiscountTargetsPort } from "./discount-targets.port.js";
import { createDiscountUsageReader } from "./discount-usage.reader.js";
import { OrderDiscountsRepository } from "./order-discounts.repository.js";
import { PriceAdjusterRegistry } from "./price-adjuster.registry.js";

/**
 * The host side of pricing (discounts plan 4 and 4.1): the price adjuster registry of the loaded features, the one
 * evaluation of a discount selection (`DiscountEvaluator`), the one discount snapshot writer, the discount outbox events
 * (`DiscountEvents`) and the public
 * deprecated `DISCOUNT_USAGE` reader (use facts on a connection of its own; kept until a major release), `DISCOUNT_ADMIN_WRITES` port (the host-owned
 * transaction of a feature's admin write: target locks and use facts on that one connection), `DISCOUNT_TARGETS` port
 * (removed-target marks on read) and `DISCOUNT_HISTORY` reader (a feature's admin use list and report) of the API kit. Global so the cart, the checkout and the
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
    {
      provide: DISCOUNT_ADMIN_WRITES,
      useFactory: (db: Database) => createDiscountAdminWrites(db),
      inject: [DRIZZLE],
    },
    {
      provide: DISCOUNT_TARGETS,
      useFactory: (db: Database) => createDiscountTargetsPort(db),
      inject: [DRIZZLE],
    },
    {
      provide: DISCOUNT_HISTORY,
      useFactory: (pool: pg.Pool) => createDiscountHistoryReader(pool),
      inject: [PG_POOL],
    },
  ],
  exports: [
    PriceAdjusterRegistry,
    DiscountSnapshotWriter,
    DiscountEvaluator,
    DiscountEvents,
    DISCOUNT_USAGE,
    DISCOUNT_ADMIN_WRITES,
    DISCOUNT_TARGETS,
    DISCOUNT_HISTORY,
  ],
})
export class PricingModule {}
