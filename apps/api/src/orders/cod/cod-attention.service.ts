import { listBlockedCodProfiles } from "../../integrations/cod-bank-profile-metadata.js";
import { COD_BANK_PROFILE_CARRIER } from "../../shipping/registry/cod-carrier-policy.js";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { retryOnDeadlock } from "../../common/deadlock-retry.js";
import { withTransaction, type DbExecutor } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { AdminAuditWriter } from "../../privacy/audit/admin-audit.writer.js";
import { OrdersRepository } from "../orders.repository.js";
import {
  CodAttentionRepository,
  type CodAttentionRow,
  type DispatchDeadlineRow,
  type NewCodAttention,
  type OpenCodAttentionRow,
  type OverdueClaimRow,
} from "./cod-attention.repository.js";

export type ResolveCodAttentionResult =
  | { readonly ok: true; readonly item: CodAttentionRow }
  /** `not_found`: no such order, or the item is not one of the order's. */
  | { readonly ok: false; readonly reason: "not_found" | "already_resolved" };

/** The attention list: a page of open items and derived COD work. */
export interface CodAttentionList {
  readonly items: readonly OpenCodAttentionRow[];
  readonly total: number;
  readonly pastDispatchDeadline: readonly DispatchDeadlineRow[];
  readonly manualWaybillsNeeded: readonly DispatchDeadlineRow[];
  readonly overdueClaims: readonly OverdueClaimRow[];
  readonly blockedProfiles: Awaited<ReturnType<typeof listBlockedCodProfiles>>;
}

/** How many derived "past dispatch deadline, waybill live" orders the list shows at most (oldest deadline first). */
export const PAST_DISPATCH_DEADLINE_LIMIT = 100;
const MANUAL_WAYBILLS_NEEDED_LIMIT = 100;

/**
 * A COD carrier operation claim older than this is listed as overdue (ADR 0063 §6). A create or cancel answer comes
 * within the carrier timeout (15 s) and a lost one is reconciled within minutes, so a claim still open after 15 minutes
 * needs a person (reconcile, refresh or confirm absence). It only lists the shipment: time never settles a claim.
 */
export const COD_CLAIM_OVERDUE_AFTER_MS = 15 * 60_000;

/** How many derived overdue claims the list shows at most (oldest claim first). */
export const OVERDUE_CLAIMS_LIMIT = 100;

/**
 * COD attention items (ADR 0063 §3, §8, §10): work for a person that a refusal or a carrier fact leaves behind. `record`
 * writes an item in its OWN committed transaction, so the rollback of the refused request that found it cannot lose it;
 * `recordIn` writes it in the caller's transaction (a carrier result that commits with it). Both are idempotent: an open
 * item with the same order, code, payout reference and shipment is kept as it is. An admin resolves an item with a
 * note; the resolution is audited (`cod_attention.resolved`) and the item is kept for history. References and amounts
 * never go to logs, events or the audit detail.
 */
@Injectable()
export class CodAttentionService {
  private readonly logger = new Logger("CodAttention");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(CodAttentionRepository) private readonly attention: CodAttentionRepository,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(AdminAuditWriter) private readonly audit: AdminAuditWriter,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** `true` when a new item was written. */
  async record(item: NewCodAttention): Promise<boolean> {
    return retryOnDeadlock(
      () => withTransaction(this.database, (tx) => this.attention.insertOpen(tx, item)),
      (message) => this.logger.warn(message),
    );
  }

  /** `record` in the caller's transaction. */
  async recordIn(db: DbExecutor, item: NewCodAttention): Promise<boolean> {
    return this.attention.insertOpen(db, item);
  }

  /** Every item of the orders (open and resolved), oldest first. */
  listOfOrders(db: DbExecutor, orderIds: readonly string[]): Promise<CodAttentionRow[]> {
    return this.attention.listOfOrders(db, orderIds);
  }

  async list(limit: number, offset: number): Promise<CodAttentionList> {
    const items = await this.attention.listOpen(this.database, limit, offset);
    const total = await this.attention.countOpen(this.database);
    const now = this.clock.now();
    const pastDispatchDeadline = await this.attention.listPastDispatchDeadline(
      this.database,
      now,
      PAST_DISPATCH_DEADLINE_LIMIT,
    );
    const manualWaybillsNeeded = await this.attention.listManualWaybillsNeeded(
      this.database,
      now,
      MANUAL_WAYBILLS_NEEDED_LIMIT,
    );
    const overdueClaims = await this.attention.listOverdueClaims(
      this.database,
      new Date(now.getTime() - COD_CLAIM_OVERDUE_AFTER_MS),
      OVERDUE_CLAIMS_LIMIT,
    );
    const blockedProfiles = await listBlockedCodProfiles(this.database, COD_BANK_PROFILE_CARRIER);
    return {
      items,
      total,
      pastDispatchDeadline,
      manualWaybillsNeeded,
      overdueClaims,
      blockedProfiles,
    };
  }

  /**
   * Resolves one open item of the order with the admin's note (1 to 500 characters, validated by the route), under the
   * order lock then the item lock. An already resolved item is refused, so a resolution is never overwritten.
   */
  async resolve(
    orderId: string,
    attentionId: string,
    adminId: string | null,
    note: string,
  ): Promise<ResolveCodAttentionResult> {
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx): Promise<ResolveCodAttentionResult> => {
          const order = await this.orders.lockById(tx, orderId);
          const item =
            order === undefined
              ? undefined
              : await this.attention.lockOfOrder(tx, orderId, attentionId);
          if (item === undefined) {
            return { ok: false, reason: "not_found" };
          }
          if (item.resolvedAt !== null) {
            return { ok: false, reason: "already_resolved" };
          }
          const resolved = await this.attention.resolve(tx, item.id, { by: adminId, note });
          await this.audit.record(tx, adminId, {
            action: "cod_attention.resolved",
            targetKind: "order",
            targetId: orderId,
            detail: { code: item.code },
          });
          return { ok: true, item: resolved };
        }),
      (message) => this.logger.warn(message),
    );
  }
}
