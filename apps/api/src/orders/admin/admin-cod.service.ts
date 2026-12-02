import { Inject, Injectable } from "@nestjs/common";
import { notFound, ruleViolation } from "../../common/problem.js";
import { CodAttentionService } from "../cod/cod-attention.service.js";
import { CodClosureService, type CodClosureRefusal } from "../cod/cod-closure.service.js";
import { CodSettlementService, type CodSettlementRefusal } from "../cod/cod-settlement.service.js";
import { AdminOrderViewService } from "./admin-order-view.js";
import type {
  AdminCodAttentionList,
  CodClosureBody,
  CodSettlementBody,
  ListCodAttentionQuery,
  ResolveCodAttentionBody,
} from "./admin-cod.schemas.js";
import type { AdminOrderDetail } from "./admin-orders.schemas.js";

/**
 * The cash-on-delivery admin actions (ADR 0063 §3, §4, §10): confirm a payout, close a refusal or loss, resolve an
 * attention item, list the open ones. Every order change goes through the COD services, which go through `OrdersService`
 * (the only status writer); here results are only mapped to problem codes (every refusal is 409 `rule_violation`).
 */
@Injectable()
export class AdminCodService {
  constructor(
    @Inject(CodSettlementService) private readonly settlement: CodSettlementService,
    @Inject(CodClosureService) private readonly closure: CodClosureService,
    @Inject(CodAttentionService) private readonly attention: CodAttentionService,
    @Inject(AdminOrderViewService) private readonly views: AdminOrderViewService,
  ) {}

  async settle(
    orderId: string,
    adminId: string,
    body: CodSettlementBody,
  ): Promise<AdminOrderDetail> {
    const result = await this.settlement.settle(orderId, adminId, {
      payoutReference: body.payoutReference,
      gross: body.gross,
      net: body.net ?? null,
    });
    if (!result.ok) {
      throw result.reason === "not_found"
        ? notFound("Order")
        : ruleViolation(SETTLEMENT_REFUSALS[result.reason], result.reason);
    }
    return this.require(orderId);
  }

  async close(orderId: string, adminId: string, body: CodClosureBody): Promise<AdminOrderDetail> {
    const result = await this.closure.close(orderId, adminId, {
      disposition: body.disposition,
      reason: body.reason,
      evidenceReference: body.evidenceReference ?? null,
    });
    if (!result.ok) {
      throw result.reason === "not_found"
        ? notFound("Order")
        : ruleViolation(CLOSURE_REFUSALS[result.reason], result.reason);
    }
    return this.require(orderId);
  }

  async resolveAttention(
    orderId: string,
    attentionId: string,
    adminId: string,
    body: ResolveCodAttentionBody,
  ): Promise<AdminOrderDetail> {
    const result = await this.attention.resolve(orderId, attentionId, adminId, body.note);
    if (!result.ok) {
      throw result.reason === "not_found"
        ? notFound("Attention item")
        : ruleViolation("This attention item is already resolved.", "already_resolved");
    }
    return this.require(orderId);
  }

  async listAttention(query: ListCodAttentionQuery): Promise<AdminCodAttentionList> {
    const list = await this.attention.list(query.limit, query.offset);
    return {
      items: list.items.map((row) => ({
        id: row.id,
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        code: row.code as AdminCodAttentionList["items"][number]["code"],
        shipmentId: row.shipmentId,
        payoutReference: row.payoutReference,
        amount:
          row.amount === null || row.currency === null
            ? null
            : { amount: row.amount, currency: row.currency },
        createdAt: row.createdAt.toISOString(),
        resolvedAt: null,
        resolvedBy: null,
        resolutionNote: null,
      })),
      total: list.total,
      limit: query.limit,
      offset: query.offset,
      pastDispatchDeadline: list.pastDispatchDeadline.map((row) => ({
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        expiresAt: row.expiresAt.toISOString(),
      })),
      manualWaybillsNeeded: list.manualWaybillsNeeded.map((row) => ({
        ...row,
        expiresAt: row.expiresAt.toISOString(),
      })),
      overdueClaims: list.overdueClaims.map((row) => ({
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        shipmentId: row.shipmentId,
        operation: row.operation as AdminCodAttentionList["overdueClaims"][number]["operation"],
        claimedAt: row.claimedAt.toISOString(),
      })),
      blockedProfiles: list.blockedProfiles,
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

const SETTLEMENT_REFUSALS: Record<Exclude<CodSettlementRefusal, "not_found">, string> = {
  invalid_transition: "Only a dispatched cash-on-delivery order can be settled.",
  cod_order_closed:
    "This cash-on-delivery order is closed. The payout was recorded for attention; handle the money by hand.",
  cod_payout_conflict: "The order is already settled with another payout.",
  amount_mismatch:
    "The gross does not equal the order total. A partial payout is recorded for attention; the order stays unpaid.",
  currency_mismatch: "The payout is not in the order currency.",
  invalid_payout_reference:
    "A payout reference holds letters, digits, punctuation, symbols and spaces only.",
  invalid_amount: "The gross is not a positive amount.",
  invalid_net_amount: "The net must be from 0 to the gross, in the gross currency.",
};

const CLOSURE_REFUSALS: Record<Exclude<CodClosureRefusal, "not_found">, string> = {
  invalid_transition:
    "Only a dispatched cash-on-delivery order that is not paid out can be closed.",
  cod_evidence_required:
    "Give the carrier's confirmation (evidence reference): a lost parcel always needs one, a return needs one until the carrier shows the parcel coming back.",
};
