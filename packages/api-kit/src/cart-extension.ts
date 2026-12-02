/*
 * The narrow cart port a feature uses to change the discount selection of the shopper's cart (discounts plan 4.1,
 * `docs/contracts/README.md`, "Pricing extension points"). The host owns everything about the cart: who owns it, its
 * lock, its pricing, its cookie.
 */

/** `@Inject(CART_EXTENSION_PORT) cart: CartExtensionPort`. Provided by the API's cart module. */
export const CART_EXTENSION_PORT = Symbol("CART_EXTENSION_PORT");

/**
 * The HTTP exchange of the feature's route, passed through unread by the feature. The host resolves the owner from the
 * request (the customer session cookie, else the cart cookie) and applies its cookie decision to the response. Nothing
 * the client sends names a cart or a customer.
 */
export interface CartExtensionCall {
  /** The incoming request (`@Req()`). */
  readonly request: unknown;
  /** The response (`@Res({ passthrough: true })`). */
  readonly response: unknown;
  /** The route's optional `locale` query, as the cart routes take it; the host validates it. */
  readonly locale?: string | undefined;
}

/** The repriced cart: exactly the body of `GET /store/cart` (`docs/api/cart.md`). Return it as the route's answer. */
export type CartExtensionCart = Readonly<Record<string, unknown>>;

/**
 * Both operations work on the EXISTING live cart of the request's owner under the cart's row lock, never create a cart,
 * and answer the repriced cart. They throw the host's problems (`ProblemException`): `400 validation_failed` for a
 * malformed code, `404 not_found` without a live cart, `409 discount_unavailable` (one generic answer, never the
 * reason) when the selection cannot be applied, including for a `source` with no registered price adjuster; the host may
 * also answer `429 too_many_requests` with `Retry-After`. One selection per cart: a successful apply replaces the
 * previous one atomically; a failed one keeps it.
 */
export interface CartExtensionPort {
  /** Selects `code` (as typed; the host normalizes it) of `source`, the caller's own feature name. Same code: no change. */
  applyDiscount(
    call: CartExtensionCall,
    selection: { readonly source: string; readonly code: string },
  ): Promise<CartExtensionCart>;
  /** Removes the selection of `source`; no selection, or one of another source, is left as it is. */
  removeDiscount(call: CartExtensionCall, source: string): Promise<CartExtensionCart>;
}
