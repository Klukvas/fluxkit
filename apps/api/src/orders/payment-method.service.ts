import { Inject, Injectable, Logger } from "@nestjs/common";
import { decideNewPaymentAttempt, parseOrderNumber } from "@fluxkit/core";
import { StoreService } from "../catalog/store/store.service.js";
import { CLOCK, type Clock } from "../auth/clock.js";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
import { notFound, ruleViolation } from "../common/problem.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { PaymentAttemptSafety } from "../payments/attempts/payment-attempt-safety.js";
import { PaymentsRepository } from "../payments/attempts/payments.repository.js";
import { PaymentMethodsService } from "../payments/payment-methods.service.js";
import { OrdersRepository, type OrderRow } from "./orders.repository.js";
import { OrdersService } from "./orders.service.js";
import { OrderViewService } from "./order-view.js";
import type { PaymentMethodBody, StoreOrder } from "./orders.schemas.js";

type OrderOwner = { kind: "guest"; accessToken: string } | { kind: "customer"; customerId: string };

/** Current-state CAS. Order then attempt locks serialize switching, payment creation and expiry; no TTL/stock writes. */
@Injectable()
export class PaymentMethodService {
  private readonly logger = new Logger("PaymentMethod");
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly orderService: OrdersService,
    @Inject(OrderViewService) private readonly views: OrderViewService,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentAttemptSafety) private readonly safety: PaymentAttemptSafety,
    @Inject(PaymentMethodsService) private readonly methods: PaymentMethodsService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(StoreService) private readonly store: StoreService,
  ) {}

  async change(
    owner: OrderOwner,
    number: string,
    input: PaymentMethodBody,
    locale?: string,
  ): Promise<StoreOrder> {
    // Validate locale independently of ownership, just like the other order routes.
    if (locale !== undefined) this.store.resolveLocale(locale);
    const parsed = parseOrderNumber(number);
    if (!parsed.ok) {
      if (owner.kind === "guest")
        this.orderService.guestMayOpen(undefined, owner.accessToken, this.clock.now());
      throw notFound("Order");
    }
    return retryOnDeadlock(
      () =>
        withTransaction(this.db, async (tx) => {
          const row =
            owner.kind === "customer"
              ? await this.orders.lockByNumberOfCustomer(tx, parsed.number, owner.customerId)
              : await this.orders.lockByNumber(tx, parsed.number);
          if (owner.kind === "guest") {
            if (!this.orderService.guestMayOpen(row, owner.accessToken, this.clock.now()))
              throw notFound("Order");
          }
          if (row === undefined) throw notFound("Order");
          const resolved = this.views.localeFor(row, locale);
          const updated = await this.apply(tx, row, input);
          return this.views.view(tx, updated, resolved);
        }),
      (message) => this.logger.warn(message),
    );
  }

  private async apply(tx: Transaction, row: OrderRow, input: PaymentMethodBody): Promise<OrderRow> {
    const now = this.clock.now();
    if (row.status !== "awaiting_payment" || row.expiresAt.getTime() <= now.getTime())
      throw ruleViolation("This order cannot change payment method.", "order_not_payable");
    if (row.paymentMethod !== input.expectedPaymentMethod)
      throw ruleViolation(
        "The selected method changed. Refresh the order.",
        "payment_method_stale",
      );
    if (row.paymentMethod === input.paymentMethod) return row;
    if (row.paymentMethod === "cod" || input.paymentMethod === "cod")
      throw ruleViolation("This payment method is unavailable.", "payment_method_unavailable");
    const attempts = await this.payments.lockAttemptsOfOrder(tx, row.id);
    const effective = await this.methods.effective(row.currency, tx);
    const decision = decideNewPaymentAttempt({
      orderStatus: "awaiting_payment",
      orderTotal: row.totalAmount,
      attempts: await this.safety.summaries(tx, attempts),
      providerAvailable: effective.providers.some(
        (provider) => provider.code === input.paymentMethod,
      ),
      now,
      orderExpiresAt: row.expiresAt,
    });
    if (!decision.ok) throw ruleViolation("The payment method cannot change now.", decision.rule);
    await this.methods.placement(
      input.paymentMethod,
      { amount: row.totalAmount, currency: row.currency },
      tx,
    );
    const updated = await this.orders.updatePaymentMethod(tx, row.id, input.paymentMethod);
    await this.orders.insertEvent(tx, {
      type: "order.payment_method_changed",
      aggregateId: row.id,
      payload: {
        orderId: row.id,
        orderNumber: row.number,
        fromMethod: row.paymentMethod,
        toMethod: input.paymentMethod,
      },
    });
    return updated;
  }
}
