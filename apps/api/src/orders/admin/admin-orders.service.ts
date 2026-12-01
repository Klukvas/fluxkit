import { Inject, Injectable } from "@nestjs/common";
import { isCodPaymentMethod, normalizeEmail, parseOrderNumber } from "@fluxkit/core";
import { toPage, type Page } from "../../common/pagination.js";
import { notFound, ruleViolation } from "../../common/problem.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { OrdersRepository, type AdminOrderFilter } from "../orders.repository.js";
import { OrdersService } from "../orders.service.js";
import { AdminOrderViewService } from "./admin-order-view.js";
import type {
  AdminOrderDetail,
  AdminOrderSummary,
  CancelOrderBody,
  ListAdminOrdersQuery,
  MarkPaidBody,
} from "./admin-orders.schemas.js";

/** The source recorded for a payment an admin reports by hand (`MarkPaidRequest.source`). */
const MANUAL_SOURCE = "manual";

/**
 * Order management for admins (`orders.read` and `orders.write`, ADR 0017). Reads go through the one admin view; every
 * change goes through `OrdersService`, the only place an order changes status, with the admin recorded as the actor
 * in the status journal. Nothing here decides a rule: results are only mapped to problem codes.
 */
@Injectable()
export class AdminOrdersService {
  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly service: OrdersService,
    @Inject(AdminOrderViewService) private readonly views: AdminOrderViewService,
  ) {}

  async list(query: ListAdminOrdersQuery): Promise<Page<AdminOrderSummary>> {
    const filter = this.toFilter(query);
    const rows = await this.orders.listForAdmin(this.database, filter, query.limit, query.offset);
    const total = await this.orders.countForAdmin(this.database, filter);
    return toPage(await this.views.summaries(this.database, rows), total, query);
  }

  async get(orderId: string): Promise<AdminOrderDetail> {
    return this.require(orderId);
  }

  async cancel(orderId: string, adminId: string, body: CancelOrderBody): Promise<AdminOrderDetail> {
    const result = await this.service.cancelAsAdmin(orderId, adminId, body.reason);
    if (!result.ok) {
      throw result.reason === "not_found"
        ? notFound("Order")
        : ruleViolation(CANCEL_REFUSALS[result.reason], result.reason);
    }
    return this.require(orderId);
  }

  async markPaid(orderId: string, adminId: string, body: MarkPaidBody): Promise<AdminOrderDetail> {
    const outcome = await this.service.markPaidManually(
      orderId,
      { amount: body.amount, providerReference: body.reference, source: MANUAL_SOURCE },
      { type: "admin", adminId },
    );
    if (!outcome.ok) {
      if (outcome.reason === "order_not_found") {
        throw notFound("Order");
      }
      if (outcome.reason === "order_not_payable" && (await this.isCod(orderId))) {
        // ADR 0063 §2: the payment method never changes once COD, so reading it after the refusal is safe.
        throw ruleViolation(COD_NOT_PAYABLE, "cod_not_payable");
      }
      throw ruleViolation(PAYMENT_REFUSALS[outcome.reason], outcome.reason);
    }
    return this.require(orderId);
  }

  private async isCod(orderId: string): Promise<boolean> {
    const order = await this.orders.findById(this.database, orderId);
    return order !== undefined && isCodPaymentMethod(order.paymentMethod);
  }

  async markFulfilled(orderId: string, adminId: string): Promise<AdminOrderDetail> {
    const result = await this.service.markFulfilled(orderId, { type: "admin", adminId });
    if (!result.ok) {
      throw result.reason === "not_found"
        ? notFound("Order")
        : ruleViolation(FULFILMENT_REFUSALS[result.reason], result.reason);
    }
    return this.require(orderId);
  }

  /** `q`: an order number the way a person types it, or an email; both are compared for equality only. */
  private toFilter(query: ListAdminOrdersQuery): AdminOrderFilter {
    const text = query.q?.trim() ?? "";
    const parsedNumber = text === "" ? undefined : parseOrderNumber(text);
    return {
      status: query.status,
      placedFrom: query.placedFrom,
      placedTo: query.placedTo,
      customerId: query.customerId,
      number: parsedNumber?.ok === true ? parsedNumber.number : undefined,
      email: text === "" ? undefined : normalizeEmail(text),
    };
  }

  private async require(orderId: string): Promise<AdminOrderDetail> {
    const view = await this.views.getOrder(orderId);
    if (view === undefined) {
      throw notFound("Order");
    }
    return view;
  }
}

const CANCEL_REFUSALS = {
  invalid_transition: "The order can not be cancelled in its current status.",
  cod_waybill_pending:
    "The cash-on-delivery waybill of this order is live or its carrier answer is pending. Cancel the waybill first.",
  cod_dispatched:
    "The cash-on-delivery order was dispatched. Confirm the carrier's payout or close it as returned or lost.",
  payment_in_progress:
    "An online payment of this order is in progress. Wait until the payment provider confirms or declines it.",
} as const;

const PAYMENT_REFUSALS = {
  payment_in_progress:
    "An online payment of this order is in progress. Wait until the payment provider confirms or declines it.",
  order_not_payable: "The order is expired or cancelled, or its stock is no longer held.",
  amount_mismatch: "The amount does not equal the order total in the order currency.",
  payment_reference_conflict: "The order is already paid with another payment reference.",
  invalid_transition: "The order can not be paid in its current status.",
} as const;

const COD_NOT_PAYABLE =
  "A cash-on-delivery order is paid by the carrier's payout: dispatch it, then confirm the payout.";

const FULFILMENT_REFUSALS = {
  awaiting_stock: "A line is not on hand yet.",
  invalid_transition:
    "Only a paid order, or a cash-on-delivery order awaiting dispatch, can be fulfilled.",
  reservation_not_active: "The stock of this order is no longer held.",
  cod_waybill_required:
    "A cash-on-delivery order needs a waybill the carrier holds (created, in transit, arrived or delivered).",
  cod_waybill_pending:
    "The waybill is still being created or cancelled with the carrier. Wait for the carrier's answer.",
  cod_amount_mismatch:
    "The carrier has not confirmed the order total as the cash-on-delivery amount. Cancel the waybill and prepare a new label.",
} as const;
