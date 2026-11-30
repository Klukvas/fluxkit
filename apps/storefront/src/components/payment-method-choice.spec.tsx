import { Button, createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { initialPaymentMethodsState, type PaymentMethodsState } from "../lib/payment-methods-store";
import { messagesByLocale } from "../messages";
import { CheckoutPaymentView, PaymentMethodRadios } from "./payment-method-choice";
import { findElements, sentinelTranslator } from "./test-helpers";
const t = sentinelTranslator();
const state = (codes: string[], patch: Partial<PaymentMethodsState> = {}): PaymentMethodsState => ({
  ...initialPaymentMethodsState,
  context: { key: "ready", body: {} },
  answer: {
    methods: codes.map((code) => ({ code, kind: "online", labelKey: "ignored-untrusted-key" })),
    manualFallback: false,
    reasons: [],
  },
  ...patch,
});
function view(payment: PaymentMethodsState) {
  return CheckoutPaymentView({
    t,
    state: payment,
    contextReady: true,
    onRetry: vi.fn(),
    onSelect: vi.fn(),
  });
}
const html = (payment: PaymentMethodsState) => renderToStaticMarkup(view(payment));
describe("checkout payment chooser", () => {
  it("distinguishes loading and failed requests from valid empty/manual responses", () => {
    const loading = html({ ...initialPaymentMethodsState, pending: true });
    expect(loading).toContain("§payment.method.loading");
    expect(loading).not.toContain("§checkout.payment.note<");
    const failure = {
      messageKey: "errors.network",
      status: null,
      code: null,
      retryAfterSeconds: null,
      fieldErrors: [],
    };
    const failed = view(state([], { failure }));
    expect(renderToStaticMarkup(failed)).toContain("§payment.method.loadError");
    expect(renderToStaticMarkup(failed)).not.toContain("§checkout.payment.note<");
    expect(findElements(failed, (el) => el.type === Button)).toHaveLength(1);
    expect(html(state([]))).toContain("§payment.method.unavailable");
    expect(
      html(
        state([], {
          answer: {
            methods: [],
            manualFallback: true,
            reasons: [{ code: null, reason: "no_methods_configured" }],
          },
        }),
      ),
    ).toContain("§checkout.payment.note<");
  });
  it("free orders keep manual wording without an online promise", () => {
    const result = html(
      state([], {
        answer: {
          methods: [],
          manualFallback: true,
          reasons: [{ code: null, reason: "zero_total" }],
        },
      }),
    );
    expect(result).toContain("§checkout.payment.note<");
    expect(result).not.toContain("§checkout.payment.noteOnline");
    expect(result).not.toContain('type="radio"');
  });
  it("one method is selected text with explanation; a rejected one needs explicit fresh consent", () => {
    const single = html(state(["fake"], { selected: "fake" }));
    expect(single).toContain("§payment.method.fake");
    expect(single).toContain("§checkout.payment.single");
    expect(single).not.toContain('type="radio"');
    const rejected = view(
      state(["fake"], {
        selected: null,
        messageKey: "payment.method.unavailable",
        needsSelection: true,
      }),
    );
    expect(renderToStaticMarkup(rejected)).toContain('id="checkout-payment-error" tabindex="-1"');
    expect(renderToStaticMarkup(rejected)).not.toContain("§checkout.payment.single");
    expect(renderToStaticMarkup(rejected)).toContain("§payment.method.required");
    expect(findElements(rejected, (el) => el.type === Button)).toHaveLength(1);
  });
  it("many methods have a named fieldset and native labeled required radios with explicit choice", () => {
    const onSelect = vi.fn();
    const radios = PaymentMethodRadios({
      t,
      codes: ["monobank", "liqpay"],
      selected: null,
      onSelect,
    });
    const markup = renderToStaticMarkup(radios);
    expect(markup).toContain("<fieldset");
    expect(markup).toContain("<legend");
    expect(markup).toContain("§payment.method.required");
    const inputs = findElements(radios, (el) => el.type === "input");
    expect(inputs).toHaveLength(2);
    expect(
      inputs.every(
        (el) =>
          el.props.name === "payment-method" &&
          el.props.checked === false &&
          el.props.required === true,
      ),
    ).toBe(true);
    (inputs[1]?.props.onChange as () => void)();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("liqpay");
  });
  it.each(["en", "uk"] as const)(
    "names providers in %s, keeps fake test-only, and never exposes unknown codes or label keys",
    (locale) => {
      const translate = createTranslator(messagesByLocale[locale], locale);
      const result = renderToStaticMarkup(
        CheckoutPaymentView({
          t: translate,
          state: state(["monobank", "liqpay", "wayforpay", "fake", "raw-provider-code"]),
          contextReady: true,
          onRetry: vi.fn(),
          onSelect: vi.fn(),
        }),
      );
      expect(result).toContain("monobank");
      expect(result).toContain("LiqPay");
      expect(result).toContain("WayForPay");
      expect(result).toContain(locale === "en" ? "test only" : "лише для тестів");
      expect(result).not.toContain("raw-provider-code</span>");
      expect(result).not.toContain("ignored-untrusted-key");
      expect(result).not.toContain("{code}");
    },
  );
});
