import type { Order, StoreResult } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createMethodChangeStore } from "../lib/payment-method-change";
import { messagesByLocale } from "../messages";
import { OrderMethodChangeMessage } from "./order-method-change";

describe("order payment method conflict message", () => {
  it.each([
    ["payment_in_progress", "payment.method.switchingBlocked"],
    ["payment_method_stale", "payment.method.stale"],
  ])("keeps %s as a focusable, polite live message after the order reread", async (rule, key) => {
    const response: StoreResult<Order> = {
      ok: false,
      status: 409,
      retryAfter: null,
      problem: {
        type: "about:blank",
        status: 409,
        title: "Conflict",
        code: "rule_violation",
        rule,
        detail: "Internal payment-choice refusal must not be displayed",
      },
    };
    const reread = vi.fn();
    const store = createMethodChangeStore(vi.fn().mockResolvedValue(response), reread);
    expect(await store.change("liqpay", "fake")).toBe(false);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(store.getState().pending).toBe(false);
    for (const locale of ["en", "uk"] as const) {
      const t = createTranslator(messagesByLocale[locale], locale);
      const html = renderToStaticMarkup(
        <OrderMethodChangeMessage t={t} state={store.getState()} messageRef={null} />,
      );
      expect(html).toMatch(/^<div tabindex="-1"/);
      expect(html).toMatch(/<div role="status"[^>]*>/);
      expect(html).toContain(t(key));
      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain(response.problem.detail);
    }
  });
});
