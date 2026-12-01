import { sql } from "drizzle-orm";
import type { Transaction } from "../../common/transaction.js";
import { codAttention } from "../../database/schema/index.js";

/** The COD attention items the shipment side raises (ADR 0063 §6, §8, §10); each names the shipment. */
export type CodShipmentAttentionCode =
  | "cod_amount_unconfirmed"
  | "waybill_cancelled_after_dispatch"
  | "stale_carrier_answer"
  | "waybill_returned_before_dispatch";

interface CodShipmentAttentionItem {
  readonly orderId: string;
  readonly shipmentId: string;
  readonly code: CodShipmentAttentionCode;
}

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
  item: CodShipmentAttentionItem,
): Promise<void> {
  await tx
    .insert(codAttention)
    .values({ orderId: item.orderId, shipmentId: item.shipmentId, code: item.code })
    .onConflictDoNothing();
}

/**
 * Like `raiseCodShipmentAttention`, but only when the order never had this item for this shipment, open OR resolved: a
 * fact that tracking reports on every poll (a dispatched waybill the carrier cancelled) is raised once and, once an admin
 * resolved it, never again (step 3 review). The caller holds the order lock (ADR 0063 §6), so two polls cannot both
 * find no row.
 */
export async function raiseCodShipmentAttentionOnce(
  tx: Transaction,
  item: CodShipmentAttentionItem,
): Promise<void> {
  await tx.execute(sql`
    insert into ${codAttention} (order_id, shipment_id, code)
    select ${item.orderId}, ${item.shipmentId}, ${item.code}
    where not exists (
      select 1 from ${codAttention}
      where ${codAttention.orderId} = ${item.orderId}
        and ${codAttention.shipmentId} = ${item.shipmentId}
        and ${codAttention.code} = ${item.code}
    )
    on conflict do nothing`);
}
