import type {
  AdminCodAttention,
  AdminCodAttentionList,
  AdminConfig,
  AdminOrder,
  AdminShipment,
} from "@fluxkit/api-client";
import { createTranslator, locales, type Translator } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import {
  leftoverText,
  messagesForArea,
  renderInRouter,
  sentinelTranslator,
} from "../../test-helpers";
import { CodAttentionView } from "./cod-attention-section";
import { CLOSURE_CHECKLIST, CloseCodDialog, NoteDialog, SettleCodDialog } from "./cod-dialogs";
import { EMPTY_CLOSE } from "./cod-forms";
import { CodPanel } from "./cod-panel";
import { CodShipmentAlerts, codShipmentItems } from "./cod-shipment";
import {
  COD_ATTENTION_CODES,
  canResolveAttention,
  codAttentionKey,
  hasCodAttention,
} from "./cod-view";
import { MESSAGE_FILES } from "./index";

const sentinel = sentinelTranslator();
const noop = () => undefined;
const UAH = (amount: number) => ({ amount, currency: "UAH" });

const config: AdminConfig = {
  defaultLocale: "uk",
  locales: ["uk", "en"],
  shopCurrency: "UAH",
  currencyExponent: 2,
  supportedCurrencies: [{ code: "UAH", exponent: 2 }],
  pricesIncludeTax: true,
  lowStockThreshold: 5,
  emailDelivery: false,
  onlinePayment: false,
  search: false,
  features: [],
  media: { uploadsEnabled: false, maxBytes: 1, contentTypes: [] },
};
const money = { locale: "en", config };

/** Markup without the data the screens show as is: money, dates and the operator texts of the fixtures. */
function wordsOnly(html: string): string {
  return leftoverText(
    html
      .replace(/UAH[\s\u00a0]?[\d.,]*/g, " ")
      .replace(/[A-Z][a-z]+ \d+, \d{4}(,| at) \d+:\d+(:\d+)?[\s\u202f]?[AP]M/g, " ")
      .replace(
        /FAKE&lt;b&gt;1&lt;\/b&gt;|PAY&lt;i&gt;1&lt;\/i&gt;|BATCH &lt;b&gt;7&lt;\/b&gt;|CLAIM &lt;script&gt;9&lt;\/script&gt;|&lt;b&gt;ok&lt;\/b&gt;/g,
        " ",
      ),
  );
}

function shipment(overrides: Partial<AdminShipment> = {}): AdminShipment {
  return {
    id: "s1",
    origin: "api",
    status: "delivered",
    providerCode: "fake",
    providerService: null,
    trackingNumber: "FAKE<b>1</b>",
    carrierStatusCode: null,
    carrierStatusAt: null,
    clientReference: "7K3M-9QX2",
    declaredValue: UAH(3998),
    carrierCost: null,
    cod: UAH(3998),
    codConfirmed: UAH(3998),
    operation: null,
    payer: "recipient",
    weightGrams: 1,
    lengthMm: 1,
    widthMm: 1,
    heightMm: 1,
    seats: 1,
    createdBy: null,
    createdAt: "2026-10-25T11:00:00.000Z",
    updatedAt: "2026-10-25T11:00:00.000Z",
    cancelledAt: null,
    deliveredAt: null,
    nextTrackAt: null,
    history: [],
    ...overrides,
  };
}

function attention(overrides: Partial<AdminCodAttention> = {}): AdminCodAttention {
  return {
    id: "a1",
    code: "partial_payout",
    shipmentId: "s1",
    payoutReference: "PAY<i>1</i>",
    amount: UAH(2000),
    createdAt: "2026-10-26T10:00:00.000Z",
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    ...overrides,
  };
}

/** Only the members the COD screens read; the rest of the admin order is not rendered here. */
function order(overrides: Partial<AdminOrder> = {}): AdminOrder {
  return {
    id: "o1",
    number: "7K3M-9QX2",
    status: "fulfilled_unpaid",
    currency: "UAH",
    total: UAH(3998),
    paymentMethod: "cod",
    shipments: [shipment()],
    codShipmentId: "s1",
    codCollection: "carrier",
    codClosureDisposition: null,
    codClosureEvidence: null,
    codPayout: null,
    codAttention: [],
    ...overrides,
  } as AdminOrder;
}

function panel(
  value: AdminOrder,
  t: Translator = sentinel,
  mayResolve = true,
  dispatchDeadlinePassed = false,
): string {
  return renderInRouter(
    <CodPanel
      t={t}
      uiLocale="en"
      order={value}
      dispatchDeadlinePassed={dispatchDeadlinePassed}
      money={money}
      mayResolve={mayResolve}
      busy={false}
      onResolve={noop}
    />,
  );
}

it("replaces the cabinet instruction when the manual dispatch deadline passes", () => {
  const pending = order({ status: "awaiting_payment", codCollection: "manual", shipments: [] });
  expect(panel(pending)).toContain("§order.cod.stage.awaitingManual");
  const expired = panel(pending, sentinel, true, true);
  expect(expired).toContain("§order.cod.stage.manualDeadlinePassed");
  expect(expired).not.toContain("§order.cod.stage.awaitingManual");
  expect(panel({ ...pending, status: "expired" })).toContain(
    "§order.cod.stage.manualDeadlinePassed",
  );
});

const settledOrder = order({
  status: "fulfilled",
  codPayout: {
    payoutReference: "BATCH <b>7</b>",
    gross: UAH(3998),
    net: UAH(3700),
    createdAt: "2026-10-27T10:00:00.000Z",
  },
});
const closedOrder = order({
  status: "cancelled",
  codClosureDisposition: "lost",
  codClosureEvidence: "CLAIM <script>9</script>",
});

describe("the COD panel of the order detail", () => {
  it("translates every word and renders operator text as text", () => {
    for (const value of [
      order(),
      order({
        codAttention: [
          attention(),
          attention({
            id: "a2",
            resolvedAt: "2026-10-27T10:00:00.000Z",
            resolutionNote: "<b>ok</b>",
          }),
        ],
      }),
      settledOrder,
      closedOrder,
    ]) {
      const html = panel(value);
      expect(wordsOnly(html)).toBe("");
      expect(html).not.toMatch(/<(b|i|script)>/);
    }
  });

  it("shows the payout line and the closure", () => {
    const settled = panel(settledOrder);
    expect(settled).toContain("§order.cod.payoutReference");
    expect(settled).toContain("BATCH &lt;b&gt;7&lt;/b&gt;");
    expect(settled).toContain("§order.cod.payoutNet");
    expect(settled).toContain("§order.cod.stage.settled");
    const closed = panel(closedOrder);
    expect(closed).toContain("§order.cod.dispositionValue.lost");
    expect(closed).toContain("CLAIM &lt;script&gt;9&lt;/script&gt;");
    expect(closed).toContain("§order.cod.stage.closed");
  });

  it("offers Resolve on an open item only, and only to a session that may write orders", () => {
    const open = attention();
    const resolved = attention({
      id: "a2",
      resolvedAt: "2026-10-27T10:00:00.000Z",
      resolutionNote: "done",
    });
    const html = panel(order({ codAttention: [resolved, open] }));
    expect(html.match(/§order.cod.attention.resolve</g)).toHaveLength(1);
    expect(html).toContain("§order.cod.attention.resolved");
    // Open items first.
    expect(html.indexOf("§order.cod.attention.resolve<")).toBeLessThan(
      html.indexOf("§order.cod.attention.resolved"),
    );
    expect(panel(order({ codAttention: [open] }), sentinel, false)).not.toContain(
      "§order.cod.attention.resolve<",
    );
    expect(canResolveAttention(open, ["orders.write"])).toBe(true);
    expect(canResolveAttention(resolved, ["orders.write"])).toBe(false);
    expect(canResolveAttention(open, ["orders.read"])).toBe(false);
  });

  it("labels every attention code, an unknown one without echoing it", () => {
    expect(codAttentionKey("waybill_returned_before_dispatch")).toBe(
      "waybill_returned_before_dispatch",
    );
    expect(codAttentionKey("brand_new_code")).toBe("unknown");
    const html = panel(
      order({ codAttention: [attention({ code: "brand_new_code" as AdminCodAttention["code"] })] }),
    );
    expect(html).toContain("§order.cod.attention.code.unknown");
    expect(html).not.toContain("brand_new_code");
  });

  it("has a label and a guide line for every code in uk and en; returned before dispatch says to collect the parcel", async () => {
    for (const locale of locales) {
      const messages = await messagesForArea(locale, MESSAGE_FILES);
      for (const code of [...COD_ATTENTION_CODES, "unknown"]) {
        expect(messages[`order.cod.attention.code.${code}`], `${locale} ${code}`).toBeTruthy();
        expect(messages[`order.cod.attention.help.${code}`], `${locale} ${code}`).toBeTruthy();
      }
    }
    const en = await messagesForArea("en", MESSAGE_FILES);
    expect(en["order.cod.attention.help.waybill_returned_before_dispatch"]).toContain(
      "means back at the carrier's branch, not on the shelf: collect the parcel before selling those units",
    );
    const uk = await messagesForArea("uk", MESSAGE_FILES);
    expect(uk["order.cod.attention.help.waybill_returned_before_dispatch"]).toContain(
      "у відділенні перевізника, а не на полиці",
    );
  });

  it("renders with the real messages of both languages (no missing key)", async () => {
    for (const locale of locales) {
      const t = createTranslator(await messagesForArea(locale, MESSAGE_FILES), locale);
      const all = COD_ATTENTION_CODES.map((code, index) => attention({ id: `a${index}`, code }));
      for (const value of [
        order({ status: "awaiting_payment", codAttention: all }),
        settledOrder,
        closedOrder,
      ]) {
        expect(panel(value, t)).toContain(t("order.cod.title"));
      }
    }
  });
});

describe("the COD dialogs", () => {
  it("the payout dialog: three fields, the warning when the gross is not the total, translated", () => {
    const html = renderInRouter(
      <SettleCodDialog
        t={sentinel}
        open
        orderNumber="7K3M-9QX2"
        totalText="UAH 39.98"
        currency="UAH"
        values={{ reference: "", gross: "20", net: "" }}
        onChange={noop}
        issues={{ payoutReference: { key: "order.field.invalid_payout_reference" } }}
        grossDiffers
        retrying
        error={{ key: "order.cod.settle.amountMismatch" }}
        busy={false}
        onSubmit={noop}
        onClose={noop}
      />,
    );
    expect(leftoverText(html.replace(/UAH 39\.98|UAH/g, ""))).toBe("");
    for (const name of ["payoutReference", "gross", "net"])
      expect(html).toContain(`name="${name}"`);
    expect(html).toContain("§order.cod.settle.grossDiffers");
    expect(html).toContain("§order.field.invalid_payout_reference");
    expect(html).toContain("§order.cod.settle.retryHint");
  });

  it("the payout dialog after a lost answer: edited values warn that this is a new payout, not the retry", () => {
    const dialog = (retryEdited: boolean) =>
      renderInRouter(
        <SettleCodDialog
          t={sentinel}
          open
          orderNumber="7K3M-9QX2"
          totalText="UAH 39.98"
          currency="UAH"
          values={{ reference: "PAY-2", gross: "39.98", net: "" }}
          onChange={noop}
          issues={{}}
          grossDiffers={false}
          retrying
          retryEdited={retryEdited}
          error={null}
          busy={false}
          onSubmit={noop}
          onClose={noop}
        />,
      );
    const edited = dialog(true);
    expect(edited).toContain("§order.cod.settle.retryEdited");
    expect(edited).not.toContain("§order.cod.settle.retryHint");
    const same = dialog(false);
    expect(same).toContain("§order.cod.settle.retryHint");
    expect(same).not.toContain("§order.cod.settle.retryEdited");
  });

  it("the closure dialog: disposition, reason, evidence and the manual-return checklist with the double-adjust warning; no restock control", () => {
    const html = renderInRouter(
      <CloseCodDialog
        t={sentinel}
        open
        orderNumber="7K3M-9QX2"
        values={EMPTY_CLOSE}
        onChange={noop}
        issues={{}}
        evidenceRequired
        error={null}
        busy={false}
        onSubmit={noop}
        onClose={noop}
      />,
    );
    expect(leftoverText(html)).toBe("");
    for (const step of CLOSURE_CHECKLIST) expect(html).toContain(`§order.cod.checklist.${step}`);
    expect(html).toContain("§order.cod.checklist.doubleAdjust");
    expect(html).toContain("§order.cod.close.evidenceRequired");
    expect(html).not.toMatch(/restock/i);
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it("the note dialog (resolve, confirm absent): one required text of at most 500 characters", () => {
    const html = renderInRouter(
      <NoteDialog
        t={sentinel}
        open
        id="x"
        title="§title"
        description="§description"
        label="§label"
        submitLabel="§submit"
        value=""
        onChange={noop}
        issue={{ key: "order.field.required" }}
        error={null}
        busy
        onSubmit={noop}
        onClose={noop}
      />,
    );
    expect(leftoverText(html)).toBe("");
    expect(html).toContain('maxLength="500"');
    expect(html).toContain('required=""');
    expect(html).toContain("§order.dialog.sending");
  });
});

describe("the COD facts of a shipment card", () => {
  it("lists the amount to collect, the confirmation and an open operation; nothing without COD", () => {
    const date = (value: string) => value;
    expect(codShipmentItems(sentinel, shipment({ cod: null }), money, date)).toEqual([]);
    const ids = (value: AdminShipment) =>
      codShipmentItems(sentinel, value, money, date).map((item) => item.id);
    expect(ids(shipment())).toEqual(["cod", "codConfirmed"]);
    expect(
      ids(shipment({ operation: { kind: "create", claimedAt: "2026-10-25T11:00:00.000Z" } })),
    ).toEqual(["cod", "codConfirmed", "operation"]);
  });

  it("an open operation names the earliest time to confirm the absence while it is ahead, and only then", () => {
    const open = shipment({ operation: { kind: "create", claimedAt: "2026-10-25T11:00:00.000Z" } });
    const waiting = renderInRouter(
      <CodShipmentAlerts t={sentinel} shipment={open} confirmAbsentFrom="12:15" />,
    );
    expect(waiting).toContain("§shipment.card.operationBody");
    expect(waiting).toContain("§shipment.card.operationWait");
    const due = renderInRouter(<CodShipmentAlerts t={sentinel} shipment={open} />);
    expect(due).toContain("§shipment.card.operationBody");
    expect(due).not.toContain("§shipment.card.operationWait");
  });
});

describe("the COD attention section of the order list", () => {
  const empty: AdminCodAttentionList = {
    items: [],
    total: 0,
    limit: 20,
    offset: 0,
    pastDispatchDeadline: [],
    manualWaybillsNeeded: [],
    overdueClaims: [],
  };

  it("renders nothing without COD work", () => {
    expect(hasCodAttention(empty)).toBe(false);
    expect(
      renderInRouter(<CodAttentionView t={sentinel} uiLocale="en" money={money} list={empty} />),
    ).toBe("");
  });

  it("shows a blocked profile even with no other attention items", () => {
    const list: AdminCodAttentionList = {
      ...empty,
      blockedProfiles: [
        { orderId: "blocked", orderNumber: "COD-123", reason: "cod_profile_unavailable" },
      ],
    };
    const html = renderInRouter(
      <CodAttentionView t={sentinel} uiLocale="en" money={money} list={list} />,
    );
    expect(html).toContain("§order.codList.blockedProfilesTitle");
    expect(html).toContain("§order.codList.profileUnavailable");
    expect(html).toContain('href="/admin-ui/orders/blocked"');
  });

  it("shows a cabinet waybill task even with no other attention items", async () => {
    const list: AdminCodAttentionList = {
      ...empty,
      manualWaybillsNeeded: [
        { orderId: "manual", orderNumber: "COD-123", expiresAt: "2026-10-25T10:00:00.000Z" },
      ],
    };
    for (const [locale, title] of [
      ["en", "Waybills to create in the carrier cabinet"],
      ["uk", "Накладні, які потрібно створити в кабінеті перевізника"],
    ] as const) {
      const t = createTranslator(await messagesForArea(locale, MESSAGE_FILES), locale);
      const html = renderInRouter(
        <CodAttentionView t={t} uiLocale={locale} money={money} list={list} />,
      );
      expect(html).toContain(title);
      expect(html).toContain('href="/admin-ui/orders/manual"');
    }
  });

  it("lists the open items, the orders past their deadline and the overdue claims, each linking to its order", () => {
    const list: AdminCodAttentionList = {
      ...empty,
      items: [{ ...attention(), orderId: "o1", orderNumber: "A-1" }],
      total: 3,
      pastDispatchDeadline: [
        { orderId: "o2", orderNumber: "A-2", expiresAt: "2026-10-20T10:00:00.000Z" },
      ],
      overdueClaims: [
        {
          orderId: "o3",
          orderNumber: "A-3",
          shipmentId: "s3",
          operation: "cancel",
          claimedAt: "2026-10-20T10:00:00.000Z",
        },
      ],
    };
    expect(hasCodAttention(list)).toBe(true);
    const html = renderInRouter(
      <CodAttentionView t={sentinel} uiLocale="en" money={money} list={list} />,
    );
    expect(wordsOnly(html)).toBe("");
    for (const id of ["o1", "o2", "o3"]) expect(html).toContain(`href="/admin-ui/orders/${id}"`);
    expect(html).toContain("§order.codList.more");
    expect(html).toContain("§order.codList.operationValue.cancel");
    expect(html).not.toContain("<i>");
  });
});
