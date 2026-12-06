import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CART_CONFIG } from "../cart/cart-config.js";
import { DEFAULT_CUSTOMER_AUTH_CONFIG } from "../customers/auth/customer-auth-config.js";
import type { CustomerPrincipal } from "../customers/auth/customer-authenticator.js";
import { checkoutBody } from "../test/order-http.js";
import { CheckoutController } from "./checkout.controller.js";
import type { CheckoutService } from "./checkout.service.js";
import type { GuestOrderAttach } from "./guest-order-attach.js";
import { checkoutBodySchema, type StoreOrder } from "./orders.schemas.js";

const orderId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const customer: CustomerPrincipal = {
  customerId: "customer-id",
  email: "buyer@example.test",
  sessionId: "session-id",
};

describe("checkout response completion", () => {
  it.each([
    { scenario: "new guest order", status: 201, guestOrderId: orderId },
    { scenario: "guest replay", status: 200 },
    { scenario: "new customer order", status: 201, principal: customer },
  ] as const)("starts attachment on finish only for a new guest order ($scenario)", async (row) => {
    const responseBody = { order: { number: "ABCD-1234" } as StoreOrder };
    const checkout = {
      place: vi.fn<CheckoutService["place"]>().mockResolvedValue({
        status: row.status,
        response: responseBody,
        ...("guestOrderId" in row ? { guestOrderId: row.guestOrderId } : {}),
      }),
    };
    const guestOrders = { afterCheckout: vi.fn<GuestOrderAttach["afterCheckout"]>() };
    const controller = new CheckoutController(
      checkout as unknown as CheckoutService,
      guestOrders as unknown as GuestOrderAttach,
      { authenticate: () => ("principal" in row ? row.principal : undefined) },
      DEFAULT_CUSTOMER_AUTH_CONFIG,
      DEFAULT_CART_CONFIG,
    );
    const request = { headers: {} } as Request;
    const response = Object.assign(new EventEmitter(), { status: vi.fn() });
    const result = await controller.place(
      request,
      response as unknown as Response,
      undefined,
      checkoutBodySchema.parse(checkoutBody(1_000)),
    );
    expect(result).toBe(responseBody);
    expect(response.status).toHaveBeenCalledWith(row.status);
    expect(guestOrders.afterCheckout).not.toHaveBeenCalled();

    const expectedCalls = "guestOrderId" in row ? [[row.guestOrderId]] : [];
    response.emit("finish");
    expect(guestOrders.afterCheckout.mock.calls).toEqual(expectedCalls);
    response.emit("finish");
    expect(guestOrders.afterCheckout.mock.calls).toEqual(expectedCalls);
  });
});
