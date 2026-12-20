import type { PaymentMethods } from "@fluxkit/api-client";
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
  it("loads in the shape of the answer: two 44 px option rows and a note line in one status region", () => {
    const loading = html({ ...initialPaymentMethodsState, pending: true });
    const placeholders = [...loading.matchAll(/<div aria-hidden="true" class="([^"]*)"/g)].map(
      (match) => (match[1] as string).split(/\s+/).filter((name) => /^[hw]-/.test(name)),
    );
    expect(placeholders).toEqual([
      ["h-11", "w-full"],
      ["h-11", "w-full"],
      ["h-4", "w-2/3"],
    ]);
    expect(loading.match(/role="status"/g)).toHaveLength(1);
    expect(loading).toContain("§payment.method.loading");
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
    for (const input of inputs) {
      expect(String(input.props.className).split(" ")).toContain("checked:border-foreground");
    }
    // Each method is an outlined 44 px card, with an inset ink ring when chosen, like the delivery methods (UX plan 2026-12-09, lane D).
    const labels = markup.match(/<label class="[^"]*"/g) ?? [];
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label).toContain("border-frame border-foreground");
      expect(label).toContain("has-checked:ring-2");
      expect(label).toContain("has-checked:ring-inset");
      expect(label).toContain("has-checked:ring-foreground");
      expect(label).toContain("min-h-11");
    }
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

describe("checkout payment chooser: cash on delivery (ADR 0063 step 6)", () => {
  const cod = { code: "cod", kind: "cod" as const, labelKey: "ignored-untrusted-key" };
  const online = { code: "liqpay", kind: "online" as const, labelKey: "ignored-untrusted-key" };
  const offered = (
    methods: PaymentMethods["methods"],
    patch: Partial<PaymentMethodsState> = {},
    reasons: PaymentMethods["reasons"] = [],
  ): PaymentMethodsState => ({
    ...initialPaymentMethodsState,
    context: { key: "ready", body: {} },
    answer: { methods, manualFallback: false, reasons },
    ...patch,
  });

  it("lists COD as a native radio with the fee note tied to it by aria-describedby", () => {
    const tree = view(offered([online, cod]));
    const inputs = findElements(tree, (el) => el.type === "input", [PaymentMethodRadios]);
    expect(inputs.map((el) => el.props.value)).toEqual(["liqpay", "cod"]);
    expect(inputs[0]?.props["aria-describedby"]).toBeUndefined();
    expect(inputs[1]?.props["aria-describedby"]).toBe("payment-method-cod-note");
    const markup = renderToStaticMarkup(tree);
    expect(markup).toContain('id="payment-method-cod-note"');
    expect(markup).toContain("§payment.cod.feeNote");
    expect(markup).toContain("§payment.method.cod");
    // A mixed list makes no card promise before a choice.
    expect(markup).not.toContain("§checkout.payment.noteOnline");
    expect(markup).not.toContain("§checkout.payment.noteCod");
  });

  it("keeps the fee note out of the radio's label, so its name is the method only and the note is read once", () => {
    const markup = renderToStaticMarkup(view(offered([online, cod])));
    const labels = markup.match(/<label\b[\s\S]*?<\/label>/g) ?? [];
    const codLabel = labels.find((label) => label.includes('value="cod"'));
    expect(codLabel).toContain("§payment.method.cod");
    expect(codLabel).not.toContain("§payment.cod.feeNote");
    expect(codLabel).not.toContain('id="payment-method-cod-note"');
  });

  it("follows the choice: COD wording when COD is chosen, card wording when a card method is", () => {
    expect(html(offered([online, cod], { selected: "cod" }))).toContain(
      "§checkout.payment.noteCod",
    );
    expect(html(offered([online, cod], { selected: "cod" }))).not.toContain(
      "§checkout.payment.noteOnline",
    );
    expect(html(offered([online, cod], { selected: "liqpay" }))).toContain(
      "§checkout.payment.noteOnline",
    );
  });

  it("shows a single COD method as text with the fee note, no radio", () => {
    const markup = html(offered([cod], { selected: "cod" }));
    expect(markup).not.toContain('type="radio"');
    expect(markup).toContain("§payment.method.cod");
    expect(markup).toContain("§payment.cod.feeNote");
    expect(markup).toContain("§checkout.payment.noteCod");
  });

  it("hints why COD is not offered when the shopper can act on it, once", () => {
    const withCard = html(offered([online], {}, [{ code: "cod", reason: "shipping_not_cod" }]));
    expect(withCard).toContain("§payment.cod.unavailable.delivery");
    expect(withCard).toContain("§checkout.payment.noteOnline");
    // A COD-only shop: the reason replaces the bare "no longer available".
    const codOnly = html(offered([], {}, [{ code: "cod", reason: "backorder_lines" }]));
    expect(codOnly).toContain("§payment.cod.unavailable.backorder");
    expect(codOnly).not.toContain("§payment.method.unavailable");
    // A refused placement already says the same in the focused alert: shown once.
    const refused = html(
      offered([], { messageKey: "payment.cod.unavailable.amountLimit", needsSelection: true }, [
        { code: "cod", reason: "cod_amount_limit" },
      ]),
    );
    expect(refused.split("§payment.cod.unavailable.amountLimit")).toHaveLength(2);
    expect(refused).toContain('id="checkout-payment-error" tabindex="-1"');
    // Not actionable for the shopper: no hint, no code.
    const silent = html(offered([online], {}, [{ code: "cod", reason: "currency_not_supported" }]));
    expect(silent).not.toContain("§payment.cod");
    expect(silent).not.toContain("currency_not_supported");
  });

  it.each(["en", "uk"] as const)("words COD in %s without codes", (locale) => {
    const translate = createTranslator(messagesByLocale[locale], locale);
    const markup = renderToStaticMarkup(
      CheckoutPaymentView({
        t: translate,
        state: offered([online, cod], { selected: "cod" }, []),
        contextReady: true,
        onRetry: vi.fn(),
        onSelect: vi.fn(),
      }),
    );
    expect(markup).toContain(locale === "en" ? "Pay on delivery" : "Оплата при отриманні");
    expect(markup).toContain(
      locale === "en"
        ? "The money-transfer fee is paid separately at the carrier&#x27;s rates"
        : "Комісія за переказ сплачується окремо за тарифами перевізника",
    );
    expect(markup).not.toContain(">cod<");
  });
});
