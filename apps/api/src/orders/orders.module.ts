import {
  Global,
  Module,
  RequestMethod,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { ORDER_PAYMENTS_PORT, ORDER_READ_PORT } from "@fluxkit/core";
import { StoreModule } from "../catalog/store/store.module.js";
import { markStoreOrderResponseUncacheable } from "../common/store-path.js";
import { SavedAddressPersistenceModule } from "../customers/addresses/saved-address.persistence.module.js";
import { InventoryModule } from "../inventory/inventory.module.js";
import { PaymentAttemptsModule } from "../payments/attempts/payment-attempts.module.js";
import { ShippingStoreModule } from "../shipping/store/shipping-store.module.js";
import {
  AdminCodAttentionController,
  AdminCodOrdersController,
} from "./admin/admin-cod.controller.js";
import { AdminCodService } from "./admin/admin-cod.service.js";
import { AdminOrderViewService, PluginOrderReadPort } from "./admin/admin-order-view.js";
import { AdminOrdersController } from "./admin/admin-orders.controller.js";
import { SalesReportController } from "./admin/reports/sales-report.controller.js";
import { SalesReportReader } from "./admin/reports/sales-report.reader.js";
import { AdminOrdersService } from "./admin/admin-orders.service.js";
import { AccountOrdersController } from "./account-orders.controller.js";
import { CheckoutController } from "./checkout.controller.js";
import { PaymentMethodService } from "./payment-method.service.js";
import { CheckoutDiscounts } from "./checkout-discount.js";
import { CheckoutCodFacts } from "./checkout-cod.js";
import { CheckoutDiscovery } from "./checkout-discovery.js";
import { CheckoutOrderWriter } from "./checkout-order-writer.js";
import { CheckoutPricing } from "./checkout-pricing.js";
import { CheckoutService } from "./checkout.service.js";
import { CodAttentionRepository } from "./cod/cod-attention.repository.js";
import { CodAttentionService } from "./cod/cod-attention.service.js";
import { CodClosureService } from "./cod/cod-closure.service.js";
import { CodRepository } from "./cod/cod.repository.js";
import { CodSettlementService } from "./cod/cod-settlement.service.js";
import { GuestOrderAttach } from "./guest-order-attach.js";
import { OrderStockEffects } from "./order-stock-effects.js";
import { OrderViewService } from "./order-view.js";
import { ORDERS_CONFIG, type OrdersConfig } from "./orders-config.js";
import { OrdersRepository } from "./orders.repository.js";
import { OrdersService } from "./orders.service.js";
import { StoreOrdersController } from "./store-orders.controller.js";
import { StoreOrdersService } from "./store-orders.service.js";

/** `Cache-Control: no-store` before any guard or handler, so success and every error alike carry it. */
function storeOrderNoStore(request: Request, response: Response, next: NextFunction): void {
  markStoreOrderResponseUncacheable(request, response);
  next();
}

export interface OrdersModuleOptions {
  config: OrdersConfig;
}

/**
 * Checkout and orders (ADR 0015, 0017, plan steps 5b and 6): `POST /store/checkout`, the guest order routes under
 * `/store/orders` and the customer's own under `/store/account/orders`, the admin order routes under `/admin/orders`,
 * plus the order domain service (status transitions, `markPaid`, cancellations, expiry of one order) that the admin API
 * and the scheduler use, and the `OrderReadPort` (the admin order view). Core, no feature flag. Global because `OrdersService` (and the `ORDER_PAYMENTS_PORT` it implements) is how other modules and
 * plugins act on orders. Needs the globals of `AuthModule` (clock), `CustomerAuthModule`, `RateLimitModule`,
 * `CommonModule`, `CartModule` (pricing, repository) and the database; stock comes from `InventoryModule`.
 */
@Global()
@Module({})
export class OrdersModule implements NestModule {
  static register(options: OrdersModuleOptions): DynamicModule {
    return {
      module: OrdersModule,
      // The payment tables: the cancel, mark-paid and expiry guards of ADR 0032 decisions 8 and 10.
      imports: [
        StoreModule,
        InventoryModule,
        ShippingStoreModule,
        PaymentAttemptsModule,
        SavedAddressPersistenceModule,
      ],
      controllers: [
        CheckoutController,
        StoreOrdersController,
        AccountOrdersController,
        AdminOrdersController,
        SalesReportController,
        AdminCodOrdersController,
        AdminCodAttentionController,
      ],
      providers: [
        { provide: ORDERS_CONFIG, useValue: options.config },
        OrdersRepository,
        OrdersService,
        GuestOrderAttach,
        OrderStockEffects,
        CodRepository,
        CodAttentionRepository,
        CodAttentionService,
        CodSettlementService,
        CodClosureService,
        OrderViewService,
        CheckoutService,
        CheckoutDiscounts,
        CheckoutPricing,
        CheckoutDiscovery,
        CheckoutOrderWriter,
        CheckoutCodFacts,
        PaymentMethodService,
        StoreOrdersService,
        AdminOrderViewService,
        PluginOrderReadPort,
        AdminOrdersService,
        SalesReportReader,
        AdminCodService,
        { provide: ORDER_PAYMENTS_PORT, useExisting: OrdersService },
        { provide: ORDER_READ_PORT, useExisting: PluginOrderReadPort },
      ],
      exports: [
        OrdersService,
        GuestOrderAttach,
        // The shipping side records carrier facts as COD attention in its result transactions (ADR 0063 §6).
        CodAttentionService,
        OrdersRepository,
        OrderViewService,
        AdminOrderViewService,
        ORDER_PAYMENTS_PORT,
        ORDER_READ_PORT,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(storeOrderNoStore).forRoutes({ path: "{*path}", method: RequestMethod.ALL });
  }
}
