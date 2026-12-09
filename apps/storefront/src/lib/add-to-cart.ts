/**
 * Quantity per cart line: 1 to 999 (docs/api/cart.md). The API still validates it; the cart store checks it first only to
 * avoid a pointless request. The request itself, its failures and the cart answer live in `lib/cart-store.ts`.
 */
export const MIN_LINE_QUANTITY = 1;
export const MAX_LINE_QUANTITY = 999;

/**
 * The most units of a variant one order may hold (ADR 0072): the variant's own `maxOrderQuantity` (1 to 999, from the API),
 * else the line limit. Display only: the API judges every quantity against the value it reads.
 */
export function effectiveLineLimit(maxOrderQuantity: number | null): number {
  return maxOrderQuantity ?? MAX_LINE_QUANTITY;
}

/** Units one more add may still put on a line that already holds `inCart`, under the line's `limit` (0 when full). */
export function lineRoom(inCart: number, limit: number): number {
  return Math.max(0, limit - inCart);
}

/**
 * What one more add may still put on a variant's line, from the cart the browser last read (plan 2026-11-03): the line
 * limit, and, when the API says the checkout would refuse the line for stock (`insufficientStock`), nothing more than the
 * count it gave (`maxQuantity`) minus the line's quantity, or nothing at all in the defensive case of a short line without
 * a count (an API older than 2026-12-08). `stock` is that hint, for the message. The API still judges every add; the
 * cart's hint follows its answers.
 */
export function addRoom(
  line: { quantity: number; insufficientStock: boolean; maxQuantity: number | null } | undefined,
  limit: number,
): { inCart: number; room: number; stock: { available: number | null } | null } {
  const inCart = line?.quantity ?? 0;
  const byLimit = lineRoom(inCart, limit);
  if (line === undefined || !line.insufficientStock) return { inCart, room: byLimit, stock: null };
  const available = line.maxQuantity;
  const byStock = available === null ? 0 : Math.max(0, available - inCart);
  return { inCart, room: Math.min(byLimit, byStock), stock: { available } };
}

/**
 * The product page's room (UX plan 2026-12-09, owner's answer Q3): `addRoom`, further capped by the variant's orderable
 * count from the product detail (`orderableQuantity`, given while stock is low) less what the cart holds. A short cart
 * line's own count (`addRoom`'s `stock`) wins: that answer is fresher than the page's. `stockBound` is the orderable count
 * when it, not the order limit, sets the room (it is below the limit), else `null`; the page then says "only N available".
 * `orderable` is `null` for a variant that cannot be added anyway (sold out), so no stock note repeats the sold-out badge.
 */
export function purchaseRoom(
  line: Parameters<typeof addRoom>[0],
  limit: number,
  orderable: number | null,
): ReturnType<typeof addRoom> & { stockBound: number | null } {
  const room = addRoom(line, limit);
  if (room.stock !== null || orderable === null || orderable >= limit) {
    return { ...room, stockBound: null };
  }
  return {
    ...room,
    room: Math.min(room.room, Math.max(0, orderable - room.inCart)),
    stockBound: orderable,
  };
}

/**
 * The product detail's `orderableQuantity` as a stock count: the API caps it by the variant's order limit, so a count equal to
 * the limit the page loaded with (`pageLimit`) may be that limit, not the stock. Only a count below it says the stock;
 * otherwise `null`, and a later, higher limit (a `quantity_limit` refusal) is not held to an old cap (review of lane A3).
 */
export function stockOnlyCount(orderable: number | null, pageLimit: number): number | null {
  return orderable !== null && orderable < pageLimit ? orderable : null;
}

/** The note under the product page's quantity field; the page renders it inside one polite live region (review Q14). */
export type QuantityNote =
  | { kind: "cartShort"; available: number | null; inCart: number }
  | { kind: "overLimit"; limit: number }
  | { kind: "stockAll"; inCart: number }
  | { kind: "stockNone" }
  | { kind: "atLimit"; inCart: number; limit: number }
  | { kind: "stockOnly"; available: number; inCart: number };

/**
 * Which note the quantity field needs, `null` for none. Nothing more fits (`room` 0): the cart's short line, a line above a
 * lowered limit, all the stock already in the cart (or none left), else the order limit. Room left but the field at the
 * stock bound: "only N available" (owner's Q3).
 */
export function quantityNote(input: {
  inCart: number;
  room: number;
  limit: number;
  stock: ReturnType<typeof addRoom>["stock"];
  stockBound: number | null;
  quantity: number;
}): QuantityNote | null {
  const { inCart, room, limit, stock, stockBound, quantity } = input;
  if (room === 0) {
    if (stock !== null) return { kind: "cartShort", available: stock.available, inCart };
    if (inCart > limit) return { kind: "overLimit", limit };
    if (stockBound !== null)
      return inCart === 0 ? { kind: "stockNone" } : { kind: "stockAll", inCart };
    return { kind: "atLimit", inCart, limit };
  }
  if (stockBound !== null && quantity >= room) {
    return { kind: "stockOnly", available: stockBound, inCart };
  }
  return null;
}

/**
 * `atLimit` / `overLimit` name the cart's quantity and the line's limit; `cart.limit.exceeded` is for a line that already
 * holds more than its limit (the shop lowered it after the add): only lowering it in the cart helps.
 */
export type AddQuantityRefusal =
  | {
      messageKey: "product.quantity.atLimit" | "product.quantity.overLimit";
      values: { count: number; max: number; room: number };
    }
  | { messageKey: "cart.limit.exceeded"; values: { count: number } };

/**
 * Why adding `quantity` to a line that holds `inCart` cannot work, or `null` when it fits (review SQ-02: the API's
 * `quantity_limit` text does not know that the shopper typed 1 to a line of 999, so the product page says it with the
 * cart's own number). `inCart` comes from the cart the browser last read; the API still judges the request.
 */
/**
 * The words for the API's `quantity_limit` answer: the "already N in the cart" text when the cart was read again after the
 * refusal (`freshInCart`), else `null` and the caller keeps the API's own message (PR 213 review m1: a quantity the tab
 * read earlier may be stale when another tab changed the line). `null` too when the fresh quantity says the add fits
 * (the cart changed again): no sentence the cart contradicts; and for an empty line, where the API's text says it all.
 */
export function quantityLimitRefusal(
  quantity: number,
  freshInCart: number | undefined,
  limit: number,
): AddQuantityRefusal | null {
  // An empty line: "you already have 0" would say nothing the API's text (which names the limit) does not.
  return freshInCart === undefined || freshInCart === 0
    ? null
    : addQuantityRefusal(quantity, freshInCart, limit);
}

export function addQuantityRefusal(
  quantity: number,
  inCart: number,
  limit: number,
): AddQuantityRefusal | null {
  const room = lineRoom(inCart, limit);
  if (quantity <= room) return null;
  if (inCart > limit) return { messageKey: "cart.limit.exceeded", values: { count: limit } };
  return {
    messageKey: room === 0 ? "product.quantity.atLimit" : "product.quantity.overLimit",
    values: { count: inCart, max: limit, room },
  };
}
