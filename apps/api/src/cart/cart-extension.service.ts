import { Inject, Injectable } from "@nestjs/common";
import type { CartExtensionCall, CartExtensionCart, CartExtensionPort } from "@fluxkit/api-kit";
import type { Request, Response } from "express";
import {
  CUSTOMER_AUTHENTICATOR,
  type CustomerAuthenticator,
} from "../customers/auth/customer-authenticator.js";
import {
  CUSTOMER_AUTH_CONFIG,
  type CustomerAuthConfig,
} from "../customers/auth/customer-auth-config.js";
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
 * middleware apply to it as to the cart routes.
 */
@Injectable()
export class CartExtensionService implements CartExtensionPort {
  constructor(
    @Inject(CartService) private readonly cart: CartService,
    @Inject(CUSTOMER_AUTHENTICATOR) private readonly authenticator: CustomerAuthenticator,
    @Inject(CUSTOMER_AUTH_CONFIG) private readonly auth: CustomerAuthConfig,
    @Inject(CART_CONFIG) private readonly config: CartConfig,
  ) {}

  async applyDiscount(
    call: CartExtensionCall,
    selection: { readonly source: string; readonly code: string },
  ): Promise<CartExtensionCart> {
    return this.run(call, (owner) => this.cart.applyDiscount(owner, selection, call.locale));
  }

  async removeDiscount(call: CartExtensionCall, source: string): Promise<CartExtensionCart> {
    return this.run(call, (owner) => this.cart.removeDiscount(owner, source, call.locale));
  }

  private async run(
    call: CartExtensionCall,
    work: (owner: CartOwner) => Promise<CartOutcome>,
  ): Promise<CartExtensionCart> {
    const { request, response } = call;
    if (!isRequest(request) || !isResponse(response)) {
      throw new TypeError(
        "CartExtensionCall needs the route's @Req() request and @Res({ passthrough: true }) response",
      );
    }
    const { owner } = await resolveShopper(this.authenticator, request);
    const outcome = await work(owner);
    applyCartCookieDirective(response, outcome.cookie, {
      secure: this.auth.cookieSecure,
      ttlDays: this.config.ttlDays,
    });
    return outcome.cart;
  }
}
