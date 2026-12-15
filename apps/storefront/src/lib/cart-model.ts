import type { Cart, CartLine, Money } from "@fluxkit/api-client";
import type { Translator } from "@fluxkit/ui";
import { effectiveLineLimit, MIN_LINE_QUANTITY } from "./add-to-cart";
import { CART_BUSY_KEY, type CartState } from "./cart-store";
import { formatMoney } from "./money";

/**
 * What the cart views derive from the API's cart: flags, reasons and display strings. Nothing here adds, multiplies or
 * compares money (every total, price and flag comes from the API); the checks are about notices and state only.
 */

/** The header badge: a skeleton, the count, or empty when the cart could not be read. */
export type CartBadgeState =
  { status: "loading" } | { status: "ready"; count: number } | { status: "error" };

export function cartBadgeState(state: CartState): CartBadgeState {
  if (state.cart !== null) return { status: "ready", count: state.cart.itemCount };
  return state.status === "error" ? { status: "error" } : { status: "loading" };
}

export interface LineFlags {
  /** The price the shopper last saw, when the line has a `price_changed` notice. */
  priceChanged: Money | null;
  unavailable: boolean;
  outOfStock: boolean;
  outOfRange: boolean;
  /** An unavailable line can only be removed; every other line may change its quantity. */
  canEditQuantity: boolean;
}

export function lineFlags(line: CartLine): LineFlags {
  let priceChanged: Money | null = null;
  let unavailable = false;
  let outOfStock = false;
  let outOfRange = false;
  for (const notice of line.notices) {
    if (notice.code === "price_changed") priceChanged = notice.previousAmount;
    else if (notice.code === "unavailable") unavailable = true;
    else if (notice.code === "out_of_stock") outOfStock = true;
    else outOfRange = true;
  }
  return { priceChanged, unavailable, outOfStock, outOfRange, canEditQuantity: !unavailable };
}

/**
 * What a line says about stock (plan 2026-11-03). The API's `insufficientStock` is `true` exactly when the checkout, run
 * now, would refuse the line with `insufficient_stock`; `maxQuantity` is the count that can be ordered, given whenever the
 * line is short (`docs/api/cart.md`; owner 2026-12-08). So: `none` (0 left: remove the line), `only` (lower the quantity to
 * `available`, also 22 for 999 of 22), `short` (defensive only: a short line without a count, which an API older than
 * 2026-12-08 sent above `LOW_STOCK_THRESHOLD`; lower the quantity or remove the line). `null` when the
 * checkout would accept the line, and for a line with its own block (unavailable, out of the money range; PR 213 review
 * m5). The numbers are the server's, recomputed on every cart answer; nothing here is stored or trusted beyond display.
 */
export type LineStockHint =
  { kind: "none" } | { kind: "only"; available: number } | { kind: "short" };

export function lineStockHint(line: CartLine): LineStockHint | null {
  if (!line.insufficientStock) return null;
  const flags = lineFlags(line);
  if (flags.unavailable || flags.outOfRange) return null;
  if (line.maxQuantity === null) return { kind: "short" };
  return line.maxQuantity === 0 ? { kind: "none" } : { kind: "only", available: line.maxQuantity };
}

const STOCK_HINT_KEYS: Readonly<Record<LineStockHint["kind"], string>> = {
  none: "cart.stock.none",
  only: "cart.stock.only",
  short: "cart.stock.short",
};

/** The text of a line's stock hint (the cart line and the checkout's list say the same): a count only when the API gave one. */
export function stockHintText(t: Translator, hint: LineStockHint): string {
  return hint.kind === "only"
    ? t(STOCK_HINT_KEYS.only, { count: hint.available })
    : t(STOCK_HINT_KEYS[hint.kind]);
}

/** Whether a line holds more than its variant's own order limit (ADR 0072): the checkout refuses it with `quantity_limit`. */
export function exceedsOrderLimit(line: Pick<CartLine, "quantity" | "maxOrderQuantity">): boolean {
  return line.maxOrderQuantity !== null && line.quantity > line.maxOrderQuantity;
}

/**
 * What keeps the checkout from accepting a line's quantity, said on the line and in the lists of the cart and the checkout:
 * its variant's own order limit (ADR 0072; the checkout refuses it with `quantity_limit`) or its stock (`lineStockHint`).
 * The limit text wins only when lowering to the limit is the whole fix: the line is over the limit and the API's stock
 * count (`maxQuantity`) is absent or not below the limit. A count below the limit is a stock problem, and its text already
 * asks for a quantity the limit allows. `null` for a line with its own block (unavailable, out of the money range), as
 * `lineStockHint`.
 */
export type LineQuantityProblem =
  { kind: "limit"; limit: number } | { kind: "stock"; hint: LineStockHint };

export function lineQuantityProblem(line: CartLine): LineQuantityProblem | null {
  const flags = lineFlags(line);
  if (flags.unavailable || flags.outOfRange) return null;
  const limit = line.maxOrderQuantity;
  if (
    limit !== null &&
    exceedsOrderLimit(line) &&
    (line.maxQuantity === null || line.maxQuantity >= limit)
  ) {
    return { kind: "limit", limit };
  }
  const hint = lineStockHint(line);
  return hint === null ? null : { kind: "stock", hint };
}

/**
 * The order limit a line's stepper has reached (review Q5): at `quantity === maxOrderQuantity` its "+" stops, and the line
 * says why ("At most N per order") instead of leaving a dead button. `quantity` is what the stepper shows (the draft while
 * one exists). `null` without a limit, below it, on a line that cannot change its quantity, and while the line already
 * shows a quantity problem (`lineQuantityProblem`), whose text is then the whole story.
 */
export function lineLimitHint(line: CartLine, quantity: number): number | null {
  const limit = line.maxOrderQuantity;
  if (limit === null || quantity !== limit || !lineFlags(line).canEditQuantity) return null;
  return lineQuantityProblem(line) === null ? limit : null;
}

/** The text of a line's quantity problem (the cart line and the checkout's list say the same). */
export function quantityProblemText(t: Translator, problem: LineQuantityProblem): string {
  return problem.kind === "limit"
    ? t("cart.limit.exceeded", { count: problem.limit })
    : stockHintText(t, problem.hint);
}

/** A line's name in a list of lines: the title, with the variant's own title or chosen values when it has them. */
export function lineName(line: CartLine): string {
  if (line.variantTitle !== null) return `${line.title} (${line.variantTitle})`;
  if (line.optionValues.length === 0) return line.title;
  return `${line.title} (${line.optionValues.map((choice) => choice.value).join(", ")})`;
}

/** The id of a cart line's element on the cart page; the problem lists of the cart and the checkout link to it. */
export function cartLineAnchor(variantId: string): string {
  return `cart-line-${variantId}`;
}

/**
 * The lines the checkout would refuse for their quantity (order limit or stock), in cart order: named before the checkout
 * form is filled in.
 */
export function quantityProblemLines(cart: Cart): CartLine[] {
  return quantityProblems(cart).map((entry) => entry.line);
}

/** The same lines with their problems (never null), for lists that show both. */
export function quantityProblems(cart: Cart): { line: CartLine; problem: LineQuantityProblem }[] {
  const problems: { line: CartLine; problem: LineQuantityProblem }[] = [];
  for (const line of cart.lines) {
    const problem = lineQuantityProblem(line);
    if (problem !== null) problems.push({ line, problem });
  }
  return problems;
}

/** Whether any of these problems is an order limit: the lists then use words that are not only about stock. */
export function hasLimitProblem(problems: readonly { problem: LineQuantityProblem }[]): boolean {
  return problems.some((entry) => entry.problem.kind === "limit");
}

/**
 * The highest quantity the cart's stepper offers: the API's count when it gave one (at least the minimum, so a line with
 * none left can still be lowered), never above the line's limit (the variant's own order limit, else 999; ADR 0072).
 * Display only: the server still answers every quantity.
 */
export function quantityStepperMax(line: CartLine): number {
  const limit = effectiveLineLimit(line.maxOrderQuantity);
  const hint = lineStockHint(line);
  if (hint === null || hint.kind === "short") return limit;
  const byStock =
    hint.kind === "none" ? MIN_LINE_QUANTITY : Math.max(MIN_LINE_QUANTITY, hint.available);
  return Math.min(limit, byStock);
}

/** What the product page needs of a cart line: its quantity and its stock hint. */
export interface CartLineFacts {
  quantity: number;
  insufficientStock: boolean;
  maxQuantity: number | null;
}

/** The cart line per variant id in the cart the browser last read; `null` while there is none (still loading or failed). */
export function cartLineFacts(cart: Cart | null): ReadonlyMap<string, CartLineFacts> | null {
  if (cart === null) return null;
  return new Map(
    cart.lines.map((line) => [
      line.variantId,
      {
        quantity: line.quantity,
        insufficientStock: line.insufficientStock,
        maxQuantity: line.maxQuantity,
      },
    ]),
  );
}

export function hasPriceChange(cart: Cart): boolean {
  return cart.lines.some((line) => lineFlags(line).priceChanged !== null);
}

/**
 * Why the checkout cannot start, or `null` when it can. `purchasable` is the API's word (at least one line and no
 * unavailable line); the storefront does not recompute it. `quantity`: a line the checkout would refuse for its quantity,
 * over its variant's order limit or short of stock (the API's `insufficientStock`; `lineQuantityProblem`), said before
 * the shopper fills in the form.
 */
export function checkoutBlock(cart: Cart): "empty" | "lines" | "quantity" | null {
  if (!cart.purchasable) return cart.lines.length === 0 ? "empty" : "lines";
  return quantityProblemLines(cart).length > 0 ? "quantity" : null;
}

/**
 * Whether the cart page moves the focus to the reason of the blocked checkout button (review m5 of PR 215): only when the
 * loaded cart had a link before (`before` null, never "unread"), a block with a shown reason replaced it, and the focus was lost with the link
 * (on the page body or a non-interactive ancestor). A shopper working elsewhere on the page keeps the focus.
 */
export function focusCheckoutReason(
  before: ReturnType<typeof checkoutBlock> | "unread",
  after: ReturnType<typeof checkoutBlock>,
  focusLost: boolean,
): boolean {
  return before === null && (after === "quantity" || after === "lines") && focusLost;
}

/**
 * Whether the cart page moves the focus to its heading (UX round 2, batch 3A item 5): the last line was removed (the line
 * count went from some to none) and focus is on the body or a non-interactive ancestor. The page's live region
 * still says what happened; the heading only gives the keyboard and the screen reader a place to go on from. `null` counts
 * are a cart that is not read yet. `removedHere`: a vanished variant had a removal outstanding on this page; a cart
 * emptied elsewhere (another tab, a sign-out) moves no focus (review m7 of PR 234).
 */
export function focusCartHeading(
  before: number | null,
  after: number | null,
  focusLost: boolean,
  removedHere: boolean,
): boolean {
  return removedHere && before !== null && before > 0 && after === 0 && focusLost;
}

/**
 * The line whose title takes the focus after a removal pressed here left other lines (review Q8b; the last line's removal
 * focuses the heading, `focusCartHeading`): the first line after the removed one that is still there, else the nearest
 * one before it. `before` and `after` are the variant ids of the lines in cart order; `null` when no line remains or the
 * removed line was not in `before`.
 */
export function lineToFocusAfterRemoval(
  before: readonly string[],
  after: readonly string[],
  removed: string,
): string | null {
  const index = before.indexOf(removed);
  if (index === -1) return null;
  const remaining = new Set(after);
  const next = before.slice(index + 1).find((variantId) => remaining.has(variantId));
  if (next !== undefined) return next;
  return before.slice(0, index).findLast((variantId) => remaining.has(variantId)) ?? null;
}

/** The id of a cart line's element in the drawer: its "Go to the first" button scrolls to it (review Q15). */
export function drawerLineAnchor(variantId: string): string {
  return `drawer-line-${variantId}`;
}

/** A whole-cart write (acknowledge, clear) is in flight. */
export function isCartBusy(state: CartState): boolean {
  return state.busy.includes(CART_BUSY_KEY);
}

export function isLineBusy(state: CartState, variantId: string): boolean {
  return state.busy.includes(variantId) || isCartBusy(state);
}

/**
 * A price from a cart notice. The shop's exponent (`GET /store/config`) belongs to the shop's currency only: a price the
 * shopper saw in another currency (after `SHOP_CURRENCY` changed) is formatted with that currency's own digits.
 */
export function noticeMoney(
  money: Money,
  cartCurrency: string,
  exponent: number,
  locale: string,
): string {
  return formatMoney(money, money.currency === cartCurrency ? exponent : undefined, locale);
}

const CART_NOTICE_CODES = ["quantity_capped", "lines_dropped"] as const;

/** Message key of a `cartNotices` code of a sign-in; a code the storefront does not know yet gets the generic text. */
export function cartNoticeMessageKey(code: string): string {
  return (CART_NOTICE_CODES as readonly string[]).includes(code)
    ? `account.cartNotice.${code}`
    : "account.cartNotice.generic";
}
