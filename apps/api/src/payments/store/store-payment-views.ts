import { Inject, Injectable } from "@nestjs/common";
import {
  decideNewPaymentAttempt,
  PAYMENT_ORDER_OUTCOMES,
  shopperPaymentStatus,
  type OrderStatus,
  type PaymentOrderOutcome,
  type ShopperPaymentView,
} from "@fluxkit/core";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { ProblemException } from "../../common/problem.js";
import type { DbExecutor } from "../../common/transaction.js";
import { paymentStatusOf } from "../attempts/payment-changes.js";
import { PaymentMethodsService } from "../payment-methods.service.js";
import { PaymentAttemptSafety } from "../attempts/payment-attempt-safety.js";
import { PaymentsRepository, type PaymentRow } from "../attempts/payments.repository.js";

/** What the payment views need of an order. */
export interface PaymentOrderFacts {
  readonly paymentMethod?: string | null;
  readonly id: string;
  readonly status: string;
  /** The order total in minor units: a total of 0 has nothing to pay online (review F2). */
  readonly totalAmount: number;
  readonly currency: string;
  readonly expiresAt: Date;
}

/** The `payment` member of the store order views (ADR 0032 decision 18). */
export interface StoreOrderPaymentView {
  readonly canPay: boolean;
  readonly unavailableReason?: "payment_not_available";
  readonly providers: string[];
  readonly latest: {
    readonly paymentId: string;
    readonly status: ShopperPaymentView["status"];
    readonly failureCategory: ShopperPaymentView["failureCategory"];
    readonly expiresAt: string;
    readonly redirectUrl: string | null;
  } | null;
}

/** The answer of the store status routes (ADR 0032 decision 18). */
export interface StorePaymentStatusView {
  readonly paymentId: string;
  readonly status: ShopperPaymentView["status"];
  readonly failureCategory: ShopperPaymentView["failureCategory"];
  readonly expiresAt: string;
  readonly orderStatus: OrderStatus;
  readonly canRetry: boolean;
  readonly unavailableReason?: "payment_not_available";
}

function outcomeOf(value: string | null): PaymentOrderOutcome | null {
  if (value === null) {
    return null;
  }
  if (!PAYMENT_ORDER_OUTCOMES.includes(value as PaymentOrderOutcome)) {
    throw new RangeError(`A payment attempt has an unknown order outcome: ${value}`);
  }
  return value as PaymentOrderOutcome;
}

/** The shopper's view of one stored attempt (core `shopperPaymentStatus`): never a provider status, code or id. */
export function shopperViewOf(row: PaymentRow): ShopperPaymentView {
  return shopperPaymentStatus({
    status: paymentStatusOf(row.status),
    hasInvoice: row.providerPaymentId !== null,
    failureCode: row.failureCode,
    orderOutcome: outcomeOf(row.orderOutcome),
  });
}

/**
 * The shopper-facing payment views of an order (store order views, store status routes). Reads only. Whether a new
 * attempt is possible is core `decideNewPaymentAttempt`, the same rule the create route applies under its lock (the view
 * may be stale by the time the shopper acts; the create route decides again).
 */
@Injectable()
export class StorePaymentViews {
  constructor(
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentMethodsService) private readonly methods: PaymentMethodsService,
    @Inject(PaymentAttemptSafety) private readonly safety: PaymentAttemptSafety,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(DRIZZLE) private readonly database: Database,
  ) {}

  /**
   * The enabled providers that take the currency. None without `STOREFRONT_PUBLIC_URL`: no return or webhook URL can be
   * built, so no attempt can be created (`payment_not_available`).
   */
  async providersFor(currency: string, db?: DbExecutor): Promise<string[]> {
    return (await this.methods.effective(currency, db ?? this.database)).providers.map(
      (provider) => provider.code,
    );
  }

  /** Whether the create route would start a new attempt now (no lock: a hint for the shopper's page). */
  async canPay(
    order: PaymentOrderFacts,
    attempts: readonly PaymentRow[],
    db?: DbExecutor,
  ): Promise<boolean> {
    return (await this.eligibility(order, attempts, db)).canPay;
  }

  /** Availability is advisory here; persisted payment facts stay readable during a new-work outage. */
  private async eligibility(
    order: PaymentOrderFacts,
    attempts: readonly PaymentRow[],
    db?: DbExecutor,
  ): Promise<Pick<StoreOrderPaymentView, "canPay" | "providers" | "unavailableReason">> {
    const executor = db ?? this.database;
    try {
      // Any expected SQL/readiness fallback must unwind its savepoint before the caller continues.
      return await executor.transaction(async (tx) => {
        const effective = await this.methods.effective(order.currency, tx);
        const providers = effective.providers.map((provider) => provider.code);
        const unavailable = effective.reasons.some(
          (entry) => entry.reason === "provider_unavailable",
        );
        return {
          providers,
          ...(unavailable ? { unavailableReason: "payment_not_available" as const } : {}),
          canPay: decideNewPaymentAttempt({
            orderStatus: order.status as OrderStatus,
            orderTotal: order.totalAmount,
            attempts: await this.safety.summaries(tx, attempts),
            providerAvailable:
              order.paymentMethod === "cod"
                ? false
                : order.paymentMethod == null
                  ? providers.length > 0
                  : providers.includes(order.paymentMethod),
            now: this.clock.now(),
            orderExpiresAt: order.expiresAt,
          }).ok,
        };
      });
    } catch (error) {
      if (!(error instanceof ProblemException) || error.code !== "service_unavailable") throw error;
      return { canPay: false, providers: [], unavailableReason: "payment_not_available" };
    }
  }

  /** The `payment` member of a store order view; `db` may be the caller's transaction. */
  async orderPayment(db: DbExecutor, order: PaymentOrderFacts): Promise<StoreOrderPaymentView> {
    const attempts = await this.payments.listAttemptsOfOrder(db, order.id);
    const latest = attempts.at(-1);
    return {
      ...(await this.eligibility(order, attempts, db)),
      latest:
        latest === undefined
          ? null
          : (() => {
              const view = shopperViewOf(latest);
              return {
                paymentId: latest.id,
                status: view.status,
                failureCategory: view.failureCategory,
                expiresAt: latest.expiresAt.toISOString(),
                redirectUrl: view.status === "waiting" ? latest.redirectUrl : null,
              };
            })(),
    };
  }

  /** The answer of the store status routes for one attempt of the order. */
  async statusView(
    db: DbExecutor,
    order: PaymentOrderFacts,
    row: PaymentRow,
  ): Promise<StorePaymentStatusView> {
    const view = shopperViewOf(row);
    const attempts = await this.payments.listAttemptsOfOrder(db, order.id);
    const eligibility = await this.eligibility(order, attempts, db);
    return {
      paymentId: row.id,
      status: view.status,
      failureCategory: view.failureCategory,
      expiresAt: row.expiresAt.toISOString(),
      orderStatus: order.status as OrderStatus,
      canRetry: eligibility.canPay,
      ...(eligibility.unavailableReason === undefined
        ? {}
        : { unavailableReason: eligibility.unavailableReason }),
    };
  }
}
