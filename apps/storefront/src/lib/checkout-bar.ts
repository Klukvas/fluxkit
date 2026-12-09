import type { CheckoutBlock } from "./checkout-store";

/** The blocks whose fix is a confirm button in the summary at the top of the page: the bar offers a way there. */
const CONFIRM_BLOCKS: ReadonlySet<CheckoutBlock> = new Set([
  "pricesChanged",
  "confirmTotal",
  "confirmShipping",
]);
/** Blocks a cart line problem goes before: steps the shopper may still take, none of which can fix the cart. */
const LATER_BLOCKS: ReadonlySet<CheckoutBlock> = new Set(["paymentMethod", "shippingMethod"]);
/** Blocks that are a fault to fix, not a step still to take: their reason is in the danger colour (colour review C2). */
const DANGER_BLOCKS: ReadonlySet<CheckoutBlock> = new Set(["notPurchasable", "shippingError"]);

export type CheckoutBarReason =
  | { kind: "quantity" }
  | {
      kind: "block";
      block: Exclude<CheckoutBlock, "empty">;
      tone: "danger" | "foreground";
      /** The fix is a confirm button in the summary: the bar offers "Review", which takes the focus there. */
      review: boolean;
    };

/**
 * The reason line under the checkout's submit (UX plan 2026-12-09, lane A4), `null` for none.
 * - A cart line over its limit or above the stock (`quantityBlocked`) goes before the later steps (payment, shipping
 *   method): no later step can fix it (improve-ui plan 1, owner's Q2).
 * - "Choose a payment method" is not shown while another section leads with its own continue button (`sectionLeads`): the
 *   shopper cannot act on it yet (review finding 2).
 * Earlier blocks (loading, updating, confirmations, a cart that cannot be bought) keep their own words.
 */
export function checkoutBarReason(
  block: CheckoutBlock | null,
  quantityBlocked: boolean,
  sectionLeads: boolean,
): CheckoutBarReason | null {
  if (block === "empty") return null;
  if (quantityBlocked && (block === null || LATER_BLOCKS.has(block))) return { kind: "quantity" };
  if (block === null) return null;
  if (block === "paymentMethod" && sectionLeads) return null;
  return {
    kind: "block",
    block,
    tone: DANGER_BLOCKS.has(block) ? "danger" : "foreground",
    review: CONFIRM_BLOCKS.has(block),
  };
}
