import { NetworkError, type PaymentMethods, type StoreResult } from "@fluxkit/api-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPaymentMethodsStore,
  paymentMethodsReady,
  PAYMENT_METHOD_DEBOUNCE_MS,
} from "./payment-methods-store";
const context = { key: "cart-a", body: {} };
const answer = (codes: string[], manualFallback = false): PaymentMethods => ({
  methods: codes.map((code) => ({ code, kind: "online", labelKey: `payment.method.${code}` })),
  manualFallback,
  reasons: [],
});
const ok = (data: PaymentMethods): StoreResult<PaymentMethods> => ({ ok: true, data, status: 200 });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("checkout payment eligibility", () => {
  it.each([true, false])(
    "distinguishes a valid empty manualFallback=%s from unknown/loading",
    async (manual) => {
      const request = deferred<StoreResult<PaymentMethods>>();
      const store = createPaymentMethodsStore({ getPaymentMethods: () => request.promise });
      expect(paymentMethodsReady(store.getState(), context.key)).toBe(false);
      const read = store.read(context);
      expect(store.getState()).toMatchObject({ pending: true, answer: null });
      request.resolve(ok(answer([], manual)));
      await read;
      expect(store.getState()).toMatchObject({
        pending: false,
        answer: { manualFallback: manual },
      });
      expect(paymentMethodsReady(store.getState(), context.key)).toBe(manual);
    },
  );
  it("automatically selects one, requires an explicit choice for several, and sends no prices", async () => {
    const getPaymentMethods = vi
      .fn()
      .mockResolvedValueOnce(ok(answer(["fake"])))
      .mockResolvedValueOnce(ok(answer(["fake", "liqpay"])));
    const store = createPaymentMethodsStore({ getPaymentMethods });
    await store.read(context);
    expect(store.getState().selected).toBe("fake");
    expect(getPaymentMethods).toHaveBeenCalledWith({}, { fetchOptions: { cache: "no-store" } });
    const many = createPaymentMethodsStore({ getPaymentMethods });
    await many.read(context);
    expect(paymentMethodsReady(many.getState(), context.key)).toBe(false);
    many.select("forged");
    expect(many.getState().selected).toBeNull();
    many.select("liqpay");
    expect(paymentMethodsReady(many.getState(), context.key)).toBe(true);
    expect(paymentMethodsReady(many.getState(), "new cart or delivery total")).toBe(false);
  });
  it("discards a choice visibly and asks for consent even when one replacement remains", async () => {
    const getPaymentMethods = vi
      .fn()
      .mockResolvedValueOnce(ok(answer(["fake", "liqpay"])))
      .mockResolvedValueOnce(ok(answer(["liqpay"])));
    const store = createPaymentMethodsStore({ getPaymentMethods });
    await store.read(context);
    store.select("fake");
    await store.read({ key: "new delivery", body: { shipping: { methodCode: "pickup" } } });
    expect(store.getState()).toMatchObject({
      selected: null,
      needsSelection: true,
      messageKey: "payment.method.unavailable",
    });
    store.select("liqpay");
    expect(store.getState().messageKey).toBeNull();
  });
  it("rejects a stale 409 choice and requires fresh selection after refresh", async () => {
    const store = createPaymentMethodsStore({
      getPaymentMethods: vi.fn().mockResolvedValue(ok(answer(["fake"]))),
    });
    await store.read(context);
    await store.reject();
    expect(store.getState()).toMatchObject({ selected: null, needsSelection: true });
    expect(paymentMethodsReady(store.getState(), context.key)).toBe(false);
    store.select("fake");
    expect(paymentMethodsReady(store.getState(), context.key)).toBe(true);
  });
  it("retains an error separately from empty/manual and never exposes stale ready during a thrown refresh", async () => {
    const getPaymentMethods = vi
      .fn()
      .mockResolvedValueOnce(ok(answer(["fake"])))
      .mockRejectedValueOnce(
        new NetworkError("offline", { cause: new Error("offline"), aborted: false }),
      );
    const store = createPaymentMethodsStore({ getPaymentMethods });
    await store.read(context);
    const readiness: boolean[] = [];
    store.subscribe(() => readiness.push(paymentMethodsReady(store.getState(), context.key)));
    await store.refresh();
    expect(readiness).not.toContain(true);
    expect(store.getState()).toMatchObject({
      pending: false,
      failure: { messageKey: "errors.network" },
    });
    getPaymentMethods.mockResolvedValueOnce(ok(answer(["fake"])));
    await store.refresh();
    expect(paymentMethodsReady(store.getState(), context.key)).toBe(true);
  });
  it("fails closed and rethrows programmer errors", async () => {
    const getPaymentMethods = vi
      .fn()
      .mockResolvedValueOnce(ok(answer(["fake"])))
      .mockRejectedValueOnce(new Error("bug"));
    const store = createPaymentMethodsStore({ getPaymentMethods });
    await store.read(context);
    await expect(store.refresh()).rejects.toThrow("bug");
    expect(paymentMethodsReady(store.getState(), context.key)).toBe(false);
  });
  it("ignores a slow old context answer and an answer arriving after context became incomplete", async () => {
    const old = deferred<StoreResult<PaymentMethods>>();
    const getPaymentMethods = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(ok(answer(["liqpay"])));
    const store = createPaymentMethodsStore({ getPaymentMethods });
    const read = store.read(context);
    await store.read({ key: "new", body: {} });
    old.resolve(ok(answer(["fake"])));
    await read;
    expect(store.getState().selected).toBe("liqpay");
    await store.read(null);
    expect(paymentMethodsReady(store.getState(), "new")).toBe(false);
  });
});

it("switching to a genuine free/manual fallback drops online consent without an impossible reselection warning", async () => {
  const getPaymentMethods = vi
    .fn()
    .mockResolvedValueOnce(ok(answer(["fake"])))
    .mockResolvedValueOnce(ok(answer([], true)));
  const store = createPaymentMethodsStore({ getPaymentMethods });
  await store.read(context);
  await store.read({ key: "free cart", body: {} });
  expect(store.getState()).toMatchObject({
    selected: null,
    needsSelection: false,
    messageKey: null,
    answer: { manualFallback: true },
  });
  expect(paymentMethodsReady(store.getState(), "free cart")).toBe(true);
});

afterEach(() => vi.useRealTimers());

it("coalesces full address typing into one discovery while immediately blocking old-context placement", async () => {
  vi.useFakeTimers();
  const getPaymentMethods = vi.fn().mockResolvedValue(ok(answer(["fake"])));
  const store = createPaymentMethodsStore({ getPaymentMethods });
  await store.read(context);
  getPaymentMethods.mockClear();
  let latestKey = "";
  for (const [index] of Array.from("Example Street 15").entries()) {
    const line1 = "Example Street 15".slice(0, index + 1);
    latestKey = `delivery-${line1}`;
    store.schedule({
      key: latestKey,
      body: { shippingAddress: { countryCode: "UA", city: "Kyiv", line1 } },
    });
    expect(paymentMethodsReady(store.getState(), context.key)).toBe(false);
    expect(paymentMethodsReady(store.getState(), latestKey)).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(getPaymentMethods).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(PAYMENT_METHOD_DEBOUNCE_MS);
  expect(getPaymentMethods).toHaveBeenCalledExactlyOnceWith(
    { shippingAddress: { countryCode: "UA", city: "Kyiv", line1: "Example Street 15" } },
    { fetchOptions: { cache: "no-store" } },
  );
  expect(paymentMethodsReady(store.getState(), latestKey)).toBe(true);
  store.schedule({ key: "next", body: {} });
  store.dispose();
  await vi.runAllTimersAsync();
  expect(getPaymentMethods).toHaveBeenCalledTimes(1);
  // React strict effects may dispose and restart the same checkout instance.
  store.schedule({ key: "next", body: {} });
  await vi.runAllTimersAsync();
  expect(getPaymentMethods).toHaveBeenCalledTimes(2);
  expect(paymentMethodsReady(store.getState(), "next")).toBe(true);
});
