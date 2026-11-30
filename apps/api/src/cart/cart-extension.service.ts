import { Inject, Injectable } from "@nestjs/common";
import type { CartExtensionCall, CartExtensionCart, CartExtensionPort } from "@fluxkit/api-kit";
import type { Request, Response } from "express";
import { hashSessionToken } from "../auth/session-token.js";
import { tooManyRequests } from "../common/problem.js";
import { isStoreCartPath } from "../common/store-path.js";
import {
  CUSTOMER_AUTHENTICATOR,
  type CustomerAuthenticator,
} from "../customers/auth/customer-authenticator.js";
import {
  CUSTOMER_AUTH_CONFIG,
  type CustomerAuthConfig,
} from "../customers/auth/customer-auth-config.js";
import { RateLimiter, type RateLimitName } from "../rate-limit/rate-limiter.js";
import { CART_CONFIG, type CartConfig } from "./cart-config.js";
import { applyCartCookieDirective } from "./cart-cookie.js";
import { resolveShopper } from "./cart-owner.js";
import { CartService, type CartOutcome, type CartOwner } from "./cart.service.js";

function isRequest(value: unknown): value is Request {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { headers?: unknown }).headers === "object" &&
    (value as { headers?: unknown }).headers !== null
  );
}

/**
 * Where a feature must mount its route: the store CSRF guard and the cart `no-store` middleware cover `/store/cart` and
 * below, matched case-insensitively (`isStoreCartPath`) as Express routes them.
 */
const CART_ROUTE_PREFIX = "/store/cart/";

type DiscountChange = "apply" | "remove";

/** The two named windows of each change (discounts plan 10): per client address, and per resolved cart owner. */
const WINDOWS: Readonly<Record<DiscountChange, { address: RateLimitName; cart: RateLimitName }>> = {
  apply: { address: "couponApply", cart: "couponApplyCart" },
  remove: { address: "couponRemove", cart: "couponRemoveCart" },
};

/**
 * The cart window key of a resolved owner (no further lookup): the customer id for a signed-in shopper, so all of a
 * customer's sessions share one window, else the hash of the guest cart token (no raw token becomes a key).
 * `undefined`: a guest without a cart cookie, which has no cart to count against.
 */
function cartWindowKeyOf(owner: CartOwner): string | undefined {
  if (owner.kind === "customer") {
    return `customer:${owner.customerId}`;
  }
  return owner.token === undefined ? undefined : `cart:${hashSessionToken(owner.token)}`;
}

function isResponse(value: unknown): value is Response {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { cookie?: unknown }).cookie === "function" &&
    typeof (value as { clearCookie?: unknown }).clearCookie === "function"
  );
}

/**
 * The host's `CART_EXTENSION_PORT` (discounts plan 4.1, `docs/contracts/README.md`, "Pricing extension points"): a
 * feature route passes its request and response through unread; the owner comes from the session cookie, else the cart
 * cookie (`resolveShopper`, the one place that decides it), the selection change is `CartService.applyDiscount` /
 * `removeDiscount` on the existing cart, and the cookie decision is applied as on the cart routes. The route lives under
 * the feature's own path, so the store CSRF guard (every `/store` write) and, below `/store/cart`, the cart `no-store`
 * middleware apply to it as to the cart routes; a route mounted elsewhere is refused as a programming error. Each call
 * counts against the named windows of its change: `couponApply` / `couponRemove` per client address before the shopper
 * is resolved (no lookup for a flood), then `couponApplyCart` / `couponRemoveCart` per resolved owner (customer id, else
 * the guest cart token), so an invalid session cookie falls back to the guest's window instead of opening a fresh one.
 * Over a limit: `429 too_many_requests` with `Retry-After`.
 */
@Injectable()
export class CartExtensionService implements CartExtensionPort {
  constructor(
    @Inject(CartService) private readonly cart: CartService,
    @Inject(CUSTOMER_AUTHENTICATOR) private readonly authenticator: CustomerAuthenticator,
    @Inject(CUSTOMER_AUTH_CONFIG) private readonly auth: CustomerAuthConfig,
    @Inject(CART_CONFIG) private readonly config: CartConfig,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  async applyDiscount(
    call: CartExtensionCall,
    selection: { readonly source: string; readonly code: string },
  ): Promise<CartExtensionCart> {
    return this.run(call, "apply", (owner) =>
      this.cart.applyDiscount(owner, selection, call.locale),
    );
  }

  async removeDiscount(call: CartExtensionCall, source: string): Promise<CartExtensionCart> {
    return this.run(call, "remove", (owner) =>
      this.cart.removeDiscount(owner, source, call.locale),
    );
  }

  private async run(
    call: CartExtensionCall,
    change: DiscountChange,
    work: (owner: CartOwner) => Promise<CartOutcome>,
  ): Promise<CartExtensionCart> {
    const { request, response } = call;
    if (!isRequest(request) || !isResponse(response)) {
      throw new TypeError(
        "CartExtensionCall needs the route's @Req() request and @Res({ passthrough: true }) response",
      );
    }
    if (typeof request.path !== "string" || !isStoreCartPath(request.path)) {
      throw new Error(
        `A CART_EXTENSION_PORT route must be mounted under ${CART_ROUTE_PREFIX} (store CSRF and no-store apply there)`,
      );
    }
    // `request.ip` is the socket address unless Express `trust proxy` is set, as for `@RateLimit`; a bare address key
    // gets the store's IPv6 /64 grouping.
    await this.count(WINDOWS[change].address, request.ip ?? "unknown");
    const { owner } = await resolveShopper(this.authenticator, request);
    const cartKey = cartWindowKeyOf(owner);
    if (cartKey !== undefined) {
      await this.count(WINDOWS[change].cart, cartKey);
    }
    const outcome = await work(owner);
    applyCartCookieDirective(response, outcome.cookie, {
      secure: this.auth.cookieSecure,
      ttlDays: this.config.ttlDays,
    });
    return outcome.cart;
  }

  /** Counts the call in one named window; over its limit, 429 with `Retry-After`. */
  private async count(name: RateLimitName, key: string): Promise<void> {
    const decision = await this.limiter.attempt(name, key);
    if (!decision.allowed) {
      throw tooManyRequests("Too many requests. Try again later.", decision.retryAfterSeconds);
    }
  }
}
