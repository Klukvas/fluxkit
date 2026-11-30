import type { AdminConfig, ProblemDetails } from "@fluxkit/api-client";
import { ROLE_PERMISSIONS } from "@fluxkit/core";
import { createTranslator, type Translator } from "@fluxkit/ui";
import { beforeAll, describe, expect, it } from "vitest";
import { formatMoney } from "../../lib/format";
import {
  leftoverText,
  messagesForArea,
  paymentFixture,
  refundFixture,
  renderInRouter,
  sentinelTranslator,
} from "../../test-helpers";
import { StatusLine } from "../orders/order-parts";
import { MESSAGE_FILES } from "./index";
import { describePaymentProblem } from "./payment-outcome";
import { PaymentNoticeView, PaymentPanel } from "./payment-panel";
import { offeredPaymentActions } from "./payment-view";
import { isResolvableRefund, planResolution, REFUND_RESOLUTION_RULES } from "./refund-resolution";
import { RefundResolutionDialog } from "./refund-resolution-dialog";

const sentinel = sentinelTranslator();
const noop = () => undefined;
const OWNER = [...ROLE_PERMISSIONS.owner];
const MANAGER = [...ROLE_PERMISSIONS.manager];
const VIEWER = [...ROLE_PERMISSIONS.viewer];
const U = (amount: number) => formatMoney({ amount, currency: "UAH" }, 2, "en");
const config: AdminConfig = {
  defaultLocale: "uk",
  locales: ["uk", "en"],
  shopCurrency: "UAH",
  currencyExponent: 2,
  supportedCurrencies: [{ code: "UAH", exponent: 2 }],
  pricesIncludeTax: true,
  lowStockThreshold: 5,
  emailDelivery: false,
  onlinePayment: true,
  search: false,
  features: [],
  media: { uploadsEnabled: true, maxBytes: 1, contentTypes: [] },
};
const money = { locale: "en", config };

const UNKNOWN = refundFixture({ amount: { amount: 18900, currency: "UAH" }, status: "unknown" });
const WAYFORPAY = paymentFixture({
  providerCode: "wayforpay",
  refunds: [UNKNOWN],
  refundableAmount: { amount: 0, currency: "UAH" },
});

let en: Translator;
let uk: Translator;
beforeAll(async () => {
  en = createTranslator(await messagesForArea("en", MESSAGE_FILES), "en");
  uk = createTranslator(await messagesForArea("uk", MESSAGE_FILES), "uk");
});

function problem(rule: string): ProblemDetails {
  return {
    type: "about:blank",
    title: "x",
    status: 409,
    code: "rule_violation",
    detail: "API text never shown",
    rule,
  };
}

describe("which refunds an operator may resolve", () => {
  it("offers only an unknown or processing full refund of a succeeded WayForPay payment, with payments.refund", () => {
    expect(isResolvableRefund(WAYFORPAY, UNKNOWN, OWNER)).toBe(true);
    expect(isResolvableRefund(WAYFORPAY, { ...UNKNOWN, status: "processing" }, MANAGER)).toBe(true);
    expect(isResolvableRefund(WAYFORPAY, UNKNOWN, VIEWER)).toBe(false);
    expect(isResolvableRefund(WAYFORPAY, UNKNOWN, null)).toBe(false);
    for (const status of ["requested", "succeeded", "failed"] as const) {
      expect(isResolvableRefund(WAYFORPAY, { ...UNKNOWN, status }, OWNER), status).toBe(false);
    }
    expect(isResolvableRefund({ ...WAYFORPAY, providerCode: "fake" }, UNKNOWN, OWNER)).toBe(false);
    expect(isResolvableRefund({ ...WAYFORPAY, status: "processing" }, UNKNOWN, OWNER)).toBe(false);
    expect(
      isResolvableRefund(
        WAYFORPAY,
        { ...UNKNOWN, amount: { amount: 100, currency: "UAH" } },
        OWNER,
      ),
    ).toBe(false);
  });
});

describe("the resolution form", () => {
  it("needs an outcome and an evidence reference with the API's pattern, trimmed", () => {
    expect(planResolution({ outcome: "", evidenceReference: "" }, UNKNOWN)).toEqual({
      ok: false,
      issues: { outcome: "required", evidenceReference: "required" },
    });
    for (const reference of ["https://bank.test/1", "has space", "-lead", "a".repeat(129)]) {
      expect(
        planResolution({ outcome: "succeeded", evidenceReference: reference }, UNKNOWN),
      ).toEqual({ ok: false, issues: { evidenceReference: "invalid" } });
    }
    expect(
      planResolution({ outcome: "not_accepted", evidenceReference: "  WFP-CASE.7:a_b  " }, UNKNOWN),
    ).toEqual({
      ok: true,
      body: {
        expectedStatus: "unknown",
        outcome: "not_accepted",
        evidenceReference: "WFP-CASE.7:a_b",
      },
    });
  });

  it("sends the status the admin saw as expectedStatus", () => {
    const plan = planResolution(
      { outcome: "succeeded", evidenceReference: "CASE-1" },
      { status: "processing" },
    );
    expect(plan).toMatchObject({ ok: true, body: { expectedStatus: "processing" } });
  });

  it("explains every refusal of the resolution route with a message of its own", () => {
    for (const rule of REFUND_RESOLUTION_RULES) {
      expect(describePaymentProblem(409, problem(rule), null)).toEqual({
        key: `payment.refusal.${rule}`,
      });
      expect(en(`payment.refusal.${rule}`)).not.toBe(`payment.refusal.${rule}`);
      expect(uk(`payment.refusal.${rule}`)).not.toBe(en(`payment.refusal.${rule}`));
    }
  });
});

describe("the resolution screens", () => {
  function panel(permissions: readonly string[], payment = WAYFORPAY, busy = false): string {
    return renderInRouter(
      <PaymentPanel
        t={en}
        uiLocale="en"
        money={money}
        payments={[payment]}
        actionsFor={(entry) => offeredPaymentActions(entry, permissions)}
        onAction={noop}
        busy={busy}
        meId="11111111-1111-4111-8111-111111111111"
        emails={null}
        statusLine={<StatusLine />}
        canResolveRefund={(entry, refund) => isResolvableRefund(entry, refund, permissions)}
        onResolveRefund={noop}
      />,
      "/orders/o1",
    );
  }

  it("shows Resolve from evidence on the uncertain refund for a refund holder only", () => {
    expect(panel(OWNER)).toContain("Resolve from evidence");
    expect(panel(VIEWER)).not.toContain("Resolve from evidence");
    expect(panel(OWNER, { ...WAYFORPAY, providerCode: "fake" })).not.toContain(
      "Resolve from evidence",
    );
    expect(panel(OWNER, WAYFORPAY, true)).toMatch(
      /<button[^>]*disabled=""[^>]*>Resolve from evidence/,
    );
  });

  it("asks for the outcome and the evidence id, in words from the translator only", () => {
    const render = (t: Translator, busy = false) =>
      renderInRouter(
        <RefundResolutionDialog
          t={t}
          refund={UNKNOWN}
          money={money}
          values={{ outcome: "", evidenceReference: "https://x" }}
          issues={{ outcome: "required", evidenceReference: "invalid" }}
          error={{ key: "payment.refusal.refund_resolution_not_allowed" }}
          busy={busy}
          onChange={noop}
          onConfirm={noop}
          onClose={noop}
        />,
      );
    expect(leftoverText(render(sentinel).split("https://x").join(" "))).toBe("");
    const html = render(en);
    expect(html).toContain("Resolve this refund from evidence?");
    expect(html).toContain(U(18900));
    expect(html).toContain("The provider never accepted the refund");
    expect(html).toContain("Use only letters, digits");
    expect(html).toContain("the shop may still be sending it");
    expect(render(en, true)).toContain("Sending");
  });

  it("announces a recorded outcome and a lost answer", () => {
    const notice = (value: Parameters<typeof PaymentNoticeView>[0]["notice"]) =>
      renderInRouter(<PaymentNoticeView t={en} uiLocale="en" money={money} notice={value} />);
    expect(notice({ kind: "resolved", outcome: "succeeded" })).toContain("recorded as returned");
    expect(notice({ kind: "resolved", outcome: "not_accepted" })).toContain("refunded again");
    expect(notice({ kind: "resolveLost" })).toContain("not known whether the outcome was recorded");
  });
});
