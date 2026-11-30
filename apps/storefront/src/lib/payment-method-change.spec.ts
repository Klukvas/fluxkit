import type { Order, StoreResult } from "@fluxkit/api-client";
import { describe, expect, it, vi } from "vitest";
import {
  accountMethodChangeSource,
  createMethodChangeStore,
  guestMethodChangeSource,
} from "./payment-method-change";
const order = { number: "ABCD-1234", paymentMethod: "liqpay" } as Order;
const ok: StoreResult<Order> = { ok: true, status: 200, data: order };
const conflict = (rule: string): StoreResult<Order> => ({
  ok: false,
  retryAfter: null,
  status: 409,
  problem: {
    type: "about:blank",
    detail: "Not rendered",
    status: 409,
    title: "Conflict",
    code: "rule_violation",
    rule,
  },
});
describe("order payment method CAS", () => {
  it("sends expected current intent and joins double clicks until the fresh view is loaded", async () => {
    const source = vi.fn().mockResolvedValue(ok);
    let finish!: () => void;
    const refresh = vi.fn(
      () =>
        new Promise<void>((done) => {
          finish = done;
        }),
    );
    const store = createMethodChangeStore(source, refresh);
    const first = store.change("liqpay", "fake");
    const second = store.change("liqpay", "fake");
    expect(first).toBe(second);
    await Promise.resolve();
    expect(source).toHaveBeenCalledExactlyOnceWith({
      paymentMethod: "liqpay",
      expectedPaymentMethod: "fake",
    });
    expect(store.getState().pending).toBe(true);
    finish();
    expect(await first).toBe(true);
    expect(store.getState()).toMatchObject({ pending: false, changed: true });
  });
  it.each([
    ["payment_in_progress", "switchingBlocked"],
    ["payment_method_stale", "stale"],
    ["payment_method_unavailable", "unavailable"],
  ])("refreshes 409 %s and uses friendly localized copy", async (rule, key) => {
    const refresh = vi.fn();
    const store = createMethodChangeStore(vi.fn().mockResolvedValue(conflict(rule)), refresh);
    expect(await store.change("liqpay", "fake")).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(store.getState().messageKey).toBe(`payment.method.${key}`);
  });
  it("keeps the guest token only in the setter body and account identity only in its path", async () => {
    const setOrderPaymentMethod = vi.fn().mockResolvedValue(ok);
    const setAccountOrderPaymentMethod = vi.fn().mockResolvedValue(ok);
    const body = { paymentMethod: "liqpay", expectedPaymentMethod: "fake" };
    await guestMethodChangeSource(
      { setOrderPaymentMethod },
      "ABCD-1234",
      "private-token",
      "uk",
    )(body);
    expect(setOrderPaymentMethod).toHaveBeenCalledExactlyOnceWith(
      { number: "ABCD-1234", accessToken: "private-token", ...body },
      { locale: "uk", fetchOptions: { cache: "no-store" } },
    );
    await accountMethodChangeSource({ setAccountOrderPaymentMethod }, "ABCD-1234", "en")(body);
    expect(setAccountOrderPaymentMethod).toHaveBeenCalledExactlyOnceWith("ABCD-1234", body, {
      locale: "en",
      fetchOptions: { cache: "no-store" },
    });
  });
});
