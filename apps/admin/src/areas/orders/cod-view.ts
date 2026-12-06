import type {
  AdminCodAttention,
  AdminCodAttentionCode,
  AdminCodAttentionList,
} from "@fluxkit/api-client";
import { canRun } from "../../permissions";

/**
 * How the orders area presents the cash-on-delivery facts (ADR 0063 §4, §10): the attention item labels and whether the
 * attention list has anything to show. Pure.
 */

/** Every attention code the API sends (`docs/api/orders.md`, "Cash on delivery"), each with a label and a guide line. */
export const COD_ATTENTION_CODES = [
  "partial_payout",
  "payout_after_closure",
  "cod_amount_unconfirmed",
  "waybill_cancelled_after_dispatch",
  "waybill_returned_before_dispatch",
  "stale_carrier_answer",
] as const satisfies readonly AdminCodAttentionCode[];

/** The message suffix of an attention code; a code this build does not know reads as `unknown` (never echoed raw). */
export function codAttentionKey(code: string): string {
  return (COD_ATTENTION_CODES as readonly string[]).includes(code) ? code : "unknown";
}

/** Open items first (oldest first, as the API lists them), then the resolved ones (kept for history). */
export function sortedAttention(items: readonly AdminCodAttention[]): AdminCodAttention[] {
  return [
    ...items.filter((item) => item.resolvedAt === null),
    ...items.filter((item) => item.resolvedAt !== null),
  ];
}

/** Whether the session may resolve an item (`orders.write`); the API refuses a resolved one (`already_resolved`). */
export function canResolveAttention(
  item: Pick<AdminCodAttention, "resolvedAt">,
  permissions: readonly string[] | null,
): boolean {
  return item.resolvedAt === null && canRun(permissions, "resolveCodAttention");
}

/** Whether the shop-wide COD attention list has anything to show (open items or a derived list). */
export function hasCodAttention(list: AdminCodAttentionList): boolean {
  return (
    list.total > 0 ||
    list.items.length > 0 ||
    list.manualWaybillsNeeded.length > 0 ||
    list.pastDispatchDeadline.length > 0 ||
    list.overdueClaims.length > 0 ||
    (list.blockedProfiles?.length ?? 0) > 0
  );
}

/** Rows asked for on the orders list (the API allows 1 to 100); more open items are counted, not listed. */
export const COD_ATTENTION_PAGE_SIZE = 20;
