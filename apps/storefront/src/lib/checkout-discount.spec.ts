import type { Cart, ShippingOptions } from "@fluxkit/api-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { createCartStore } from "./cart-store";
import { createAttemptManager, webAttemptCrypto, type AttemptStorage } from "./checkout-attempt";
import { initialCheckoutValues, type CheckoutValues } from "./checkout-form";
import { createCheckoutStore, discountConsent } from "./checkout-store";
import { createShippingStore } from "./shipping-store";
import { cartLine, cartOf, shippingOption, shippingOptionsOf } from "./test-fixtures";
import { json, problem, settle, stagedClient, type PendingCall } from "./test-fetch";

/*
 * The checkout's discount consent (discounts plan 6.1, stage B): the request echoes the cart's code and the signed discount
 * total the summary shows, copied from the server's answers (never computed); a changed code re-reads the options before a
 * submit can go out; `409 discount_unavailable` shows the fresh cart and its message.
 */

afterEach(() => vi.restoreAllMocks());

const UAH = (amount: number) => ({ amount, currency: "UAH" });

/** Amounts that are NOT the sum of anything here: the browser must send exactly these. */
const discounted: Cart = cartOf([cartLine("a")], {
  subtotal: UAH(2000),
  total: UAH(1801),
  discount: { source: "coupons", code: "SAVE10", status: "applied" },
  discountTotal: UAH(-199),
});
const COURIER = shippingOption("courier", {
  price: UAH(5000),
  total: UAH(6555),
  discountAmount: UAH(0),
  payablePrice: UAH(5000),
  discountTotal: UAH(-245),
  discountStatus: "applied",
});

function values(overrides: Partial<CheckoutValues> = {}): CheckoutValues {
  return {
    ...initialCheckoutValues(checkoutConfig),
    email: "guest@example.test",
    phone: "+380441234567",
    firstName: "Ada",
    lastName: "Guest",
    "shippingAddress.city": "Kyiv",
    "shippingAddress.line1": "Street 1",
    ...overrides,
  };
}

function memoryStorage(): AttemptStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const optionCalls = (calls: PendingCall[]) =>
  calls.filter((call) => call.url.startsWith("/store/shipping/options"));
const checkoutCalls = (calls: PendingCall[]) =>
  calls.filter((call) => call.url.startsWith("/store/checkout"));

async function sentCheckouts(calls: PendingCall[], count: number): Promise<PendingCall[]> {
  for (let round = 0; round < 200 && checkoutCalls(calls).length < count; round += 1)
    await settle();
  const found = checkoutCalls(calls);
  expect(found).toHaveLength(count);
  return found;
}

async function setup(cart: Cart, options: ShippingOptions) {
  const { client, calls } = stagedClient();
  const carts = createCartStore({ client, locale: "uk", events: new EventTarget() });
  const shipping = createShippingStore({ client, cart: carts, locale: "uk" });
  const storage = memoryStorage();
  const checkout = createCheckoutStore({
    client,
    cart: carts,
    shipping,
    locale: "uk",
    config: checkoutConfig,
    attempts: () => createAttemptManager({ storage, crypto: webAttemptCrypto(globalThis.crypto) }),
  });
  carts.start();
  calls[0]?.answer(json(cart));
  await settle();
  void shipping.read({ country: "UA", cityRef: "", pickupPointRef: "" });
  await settle();
  optionCalls(calls)[0]?.answer(json(options));
  await settle();
  return { calls, carts, shipping, checkout };
}

const NO_METHODS = shippingOptionsOf([], UAH(2000));
const keyOf = (call: PendingCall | undefined) => call?.headers.get("Idempotency-Key");

describe("checkout discount consent", () => {
  it("echoes the cart's code and its signed discountTotal when the shop has no delivery methods", async () => {
    const { calls, checkout } = await setup(discounted, NO_METHODS);
    void checkout.submit(values(), { signedIn: false });
    const [request] = await sentCheckouts(calls, 1);
    expect(request?.body).toMatchObject({
      expectedTotal: UAH(1801),
      discountCode: "SAVE10",
      expectedDiscountTotal: UAH(-199),
    });
  });

  it("echoes the chosen option's total and its signed discountTotal (not the cart's) with delivery", async () => {
    const { calls, checkout } = await setup(discounted, shippingOptionsOf([COURIER], UAH(2000)));
    void checkout.submit(values({ "shipping.methodCode": "courier" }), { signedIn: false });
    const [request] = await sentCheckouts(calls, 1);
    expect(request?.body).toMatchObject({
      expectedTotal: UAH(6555),
      discountCode: "SAVE10",
      expectedDiscountTotal: UAH(-245),
      shipping: { methodCode: "courier" },
    });
  });

  it("sends no discount member at all for a code-free cart (the body before discounts)", async () => {
    const plain = cartOf([cartLine("a")], { total: UAH(1999) });
    const { calls, checkout } = await setup(plain, shippingOptionsOf([COURIER], UAH(1999)));
    void checkout.submit(values({ "shipping.methodCode": "courier" }), { signedIn: false });
    const [request] = await sentCheckouts(calls, 1);
    const body = request?.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("discountCode");
    expect(body).not.toHaveProperty("expectedDiscountTotal");
    expect(body["expectedTotal"]).toEqual(COURIER.total);
  });

  it("a new code waits for the fresh quote, then sends the fresh totals under a new key", async () => {
    const { calls, carts, checkout } = await setup(
      discounted,
      shippingOptionsOf([COURIER], UAH(2000)),
    );
    void checkout.submit(values({ "shipping.methodCode": "courier" }), { signedIn: false });
    const [first] = await sentCheckouts(calls, 1);
    first?.answer(problem(409, "too_many_requests", {}, { "Retry-After": "1" }));
    await settle();

    // The shopper replaced the code (PR 4's control writes it through the shared cart store): the options are read again.
    const replaced: Cart = {
      ...discounted,
      discount: { source: "coupons", code: "FREESHIP", status: "pending_shipping" },
      discountTotal: UAH(0),
      total: UAH(2000),
    };
    carts.applyCart(replaced);
    await settle();
    expect(optionCalls(calls)).toHaveLength(2);
    expect(
      await checkout.submit(values({ "shipping.methodCode": "courier" }), { signedIn: false }),
    ).toEqual({ kind: "blocked", reason: "shippingLoading" });

    const waived = {
      ...COURIER,
      total: UAH(2000),
      discountAmount: UAH(5000),
      payablePrice: UAH(0),
      discountTotal: UAH(-5000),
    };
    optionCalls(calls)[1]?.answer(json(shippingOptionsOf([waived], UAH(2000))));
    await settle();
    void checkout.submit(values({ "shipping.methodCode": "courier" }), { signedIn: false });
    const sent = await sentCheckouts(calls, 2);
    expect(sent[1]?.body).toMatchObject({
      expectedTotal: UAH(2000),
      discountCode: "FREESHIP",
      expectedDiscountTotal: UAH(-5000),
    });
    expect(keyOf(sent[1])).not.toBe(keyOf(sent[0]));
  });

  it("409 discount_unavailable shows the fresh cart and the translated message, keeps the key, frees the form", async () => {
    const { calls, carts, checkout } = await setup(discounted, NO_METHODS);
    const result = checkout.submit(values(), { signedIn: false });
    const fresh: Cart = {
      ...discounted,
      discount: { source: "coupons", code: "SAVE10", status: "invalid" },
      discountTotal: UAH(0),
      total: UAH(2000),
    };
    (await sentCheckouts(calls, 1))[0]?.answer(
      problem(409, "discount_unavailable", { cart: fresh }),
    );
    const outcome = await result;
    expect(outcome).toMatchObject({
      kind: "discountUnavailable",
      attempt: "keep",
      failure: { messageKey: "errors.discount_unavailable" },
    });
    expect(carts.getState().cart).toEqual(fresh);
    expect(checkout.getState().pending).toBe(false);
    expect(checkout.getState().needsConfirmation).toBe(false);
  });
});

describe("discountConsent", () => {
  it("is null without a code and copies the server's amounts otherwise", () => {
    expect(discountConsent(cartOf([cartLine("a")]), { kind: "none" })).toBeNull();
    expect(discountConsent(discounted, { kind: "none" })).toEqual({
      code: "SAVE10",
      expectedDiscountTotal: UAH(-199),
    });
    const option = { ...COURIER, available: true as const, total: UAH(6555), price: UAH(5000) };
    expect(discountConsent(discounted, { kind: "ship", option, total: option.total })).toEqual({
      code: "SAVE10",
      expectedDiscountTotal: UAH(-245),
    });
  });
});
