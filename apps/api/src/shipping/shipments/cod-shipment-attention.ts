import type { Transaction } from "../../common/transaction.js";
import { codAttention } from "../../database/schema/index.js";

/** The COD attention items the shipment side raises (ADR 0063 §6, §8, §10); each names the shipment. */
export type CodShipmentAttentionCode =
  "cod_amount_unconfirmed" | "waybill_cancelled_after_dispatch" | "stale_carrier_answer";

/**
 * Raises a carrier fact about a COD shipment that needs a person, in the caller's transaction (so it commits with the
 * change that found it). Idempotent: `ON CONFLICT DO NOTHING` against the partial unique index `cod_attention_open_key`
 * (one open item per order, code and shipment), so a retry, a replay or the next tracking poll never duplicates it.
 *
 * Deliberately local to the shipping module for PR3a step 3: the orders side writes its own payout items, and the two
 * may be unified behind one writer later. Rows carry ids and a code only, never carrier text.
 */
export async function raiseCodShipmentAttention(
  tx: Transaction,
  item: {
    readonly orderId: string;
    readonly shipmentId: string;
    readonly code: CodShipmentAttentionCode;
  },
): Promise<void> {
  await tx
    .insert(codAttention)
    .values({ orderId: item.orderId, shipmentId: item.shipmentId, code: item.code })
    .onConflictDoNothing();
}
