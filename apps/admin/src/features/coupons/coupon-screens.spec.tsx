import { createTranslator, type Translator } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import {
  leftoverText,
  messagesForArea,
  renderInRouter,
  sentinelTranslator,
} from "../../test-helpers";
import { couponFormFrom, emptyCouponForm } from "./coupon-form";
import { CouponFormView, type CouponFormViewProps } from "./coupon-form-view";
import { CouponListView, type CouponListState } from "./coupon-list-view";
import { CouponReportView } from "./coupon-report-page";
import { ChosenTargets } from "./coupon-targets";
import { CouponUsesView } from "./coupon-usage";
import { MESSAGE_FILES } from "./pages";
import { couponFixture, reportFixture } from "./test-fixtures";

const sentinel = sentinelTranslator();
const noop = () => undefined;
const en = createTranslator(await messagesForArea("en", MESSAGE_FILES), "en") as Translator;
const uk = createTranslator(await messagesForArea("uk", MESSAGE_FILES), "uk") as Translator;
const exponentOf = (currency: string) => (currency === "JPY" ? 0 : 2);
const KYIV = { timeZone: "Europe/Kyiv", exponentOf };
const NOW = Date.UTC(2026, 11, 1, 10, 0);

function form(overrides: Partial<CouponFormViewProps> = {}, t: Translator = sentinel): string {
  return renderInRouter(
    <CouponFormView
      t={t}
      mode="edit"
      values={couponFormFrom(couponFixture({ totalLimit: 5 }), KYIV)}
      onChange={noop}
      issues={{}}
      summary={[]}
      busy={false}
      canWrite
      timeZone="Europe/Kyiv"
      now={NOW}
      shopCurrency="UAH"
      currencies={["UAH", "EUR"]}
      removedTargets={new Set()}
      onSubmit={noop}
      cancelTo="/features/coupons"
      {...overrides}
    />,
  );
}

function list(state: CouponListState, t: Translator = sentinel, filtered = false): string {
  return renderInRouter(
    <CouponListView
      t={t}
      uiLocale="en"
      exponentOf={exponentOf}
      query={{ deleted: false, page: 1, ...(filtered ? { type: "fixed" as const } : {}) }}
      state={state}
      onRetry={noop}
      createLink={<a href="/admin-ui/features/coupons/new">{t("features.coupons.new")}</a>}
      hrefForOffset={(offset) => `/features/coupons?page=${String(offset / 20 + 1)}`}
    />,
  );
}

describe("the coupon list", () => {
  const ready = (
    items = [couponFixture(), couponFixture({ id: "b", code: "GONE", deleted: true })],
  ) => ({ status: "ready", data: { items, total: items.length, page: 1, limit: 20 } }) as const;

  it("renders only translated text: the code links to the coupon, the state as text, the value exactly", () => {
    const html = list(ready());
    expect(leftoverText(html.replace(/(SPRING10|GONE|10%|November|30|2026|AM|at|,|:)/g, ""))).toBe(
      "",
    );
    expect(html).toContain(
      'href="/admin-ui/features/coupons/5b2f7c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b"',
    );
    expect(html).toContain("§features.coupons.state.inactive");
    expect(html).toContain("§features.coupons.state.deleted");
    expect(html).toContain("10%");
  });

  it("has loading, failure, not-allowed, empty and filtered-empty states", () => {
    expect(list({ status: "loading" })).toContain('aria-busy="true"');
    expect(list({ status: "error", failure: { kind: "network" } })).toContain("§action.retry");
    expect(list({ status: "forbidden" })).toContain("§error.forbiddenData");
    const empty = list(ready([]));
    expect(empty).toContain("§features.coupons.list.emptyTitle");
    expect(empty).toContain("§features.coupons.new");
    const filtered = list(ready([]), sentinel, true);
    expect(filtered).toContain("§features.coupons.list.emptyFilteredTitle");
    expect(filtered).not.toContain("§features.coupons.new");
  });

  it("reads in both languages", () => {
    expect(list(ready(), en)).toContain("Inactive");
    expect(list(ready(), uk)).toContain("Неактивний");
  });
});

describe("the coupon form", () => {
  it("shows the UTC instant that will be sent next to the local time, and the zone with its offset", () => {
    const html = form(
      {
        values: { ...emptyCouponForm(), startsAt: "2026-12-01T10:00", endsAt: "" },
      },
      en,
    );
    expect(html).toContain("Saved as 2026-12-01 08:00 UTC.");
    expect(html).toContain("Empty: no limit.");
    expect(html).toContain("Europe/Kyiv, UTC+02:00");
  });

  it("shows the exact basis points of a typed percent", () => {
    expect(form({ values: { ...emptyCouponForm(), percent: "12.34" } }, en)).toContain(
      "Saved exactly as 1234 hundredths of a percent.",
    );
  });

  it("is read-only for a reader: no save, no suggestion, inputs read-only, selects disabled", () => {
    const html = form({ canWrite: false });
    expect(html).not.toContain("§features.coupons.form.save");
    expect(html).not.toContain('type="submit"');
    expect(html).toContain("readOnly");
    expect(html).toMatch(/<select[^>]*disabled/);
    expect(html).not.toContain("§features.coupons.currencies.add");
  });

  it("is frozen while the page reads the coupon again: fields read-only, the save locked, still shown", () => {
    const html = form({ frozen: true });
    expect(html).toContain("§features.coupons.form.save");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("readOnly");
  });

  it("shows the limit-below-uses refusal at the limit field", () => {
    const html = form(
      { issues: { totalLimit: { key: "features.coupons.reason.below_uses_total" } } },
      en,
    );
    expect(html).toContain("Lower than the uses counted so far.");
    expect(html).toMatch(
      /id="coupon-totalLimit"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="coupon-totalLimit"/,
    );
  });

  it("offers a code suggestion when creating, and the conflict notice where the page puts it", () => {
    const create = form({
      mode: "create",
      values: emptyCouponForm(),
      suggest: { busy: false, error: null, onSuggest: noop },
      notice: <p>conflict-notice</p>,
    });
    expect(create).toContain("§features.coupons.form.suggest");
    expect(create).toContain("conflict-notice");
  });
});

describe("the chosen targets", () => {
  it("marks a target the catalog no longer has as removed, in text", () => {
    const html = renderInRouter(
      <ChosenTargets
        t={en}
        scope="category"
        targets={["kept", "gone"]}
        removed={new Set(["gone"])}
        labelOf={(id) => (id === "kept" ? "Shirts" : null)}
        canWrite
        onRemove={noop}
      />,
    );
    expect(html).toContain("Shirts");
    expect(html).toContain("gone");
    expect(html.match(/Target removed/g)).toHaveLength(1);
    expect(html).toContain("A removed target is no longer in the catalog");
    expect(html).toContain('aria-label="Take out Shirts"');
  });

  it("labels a stored variant whose name is not known here by its id, with one note that the name is unavailable", () => {
    const chosen = (t: Translator, scope: "variant" | "category") =>
      renderInRouter(
        <ChosenTargets
          t={t}
          scope={scope}
          targets={["v-1", "v-2", "v-3"]}
          removed={new Set()}
          labelOf={(id) => (id === "v-2" ? "SKU-2 (Shirt)" : null)}
          canWrite
          onRemove={noop}
        />,
      );
    const html = chosen(en, "variant");
    expect(html).toContain("Variant v-1");
    expect(html).toContain("Variant v-3");
    expect(html).toContain("SKU-2 (Shirt)");
    expect(html).toContain('aria-label="Take out Variant v-1"');
    expect(html.match(/Names of variants saved earlier are not available here/g)).toHaveLength(1);
    expect(chosen(uk, "variant")).toContain("Варіант v-1");
    expect(
      leftoverText(chosen(sentinel, "variant").replace(/(v-1|v-3|SKU-2 \(Shirt\))/g, "")),
    ).toBe("");
    // A category or product without a name yet (still loading, or its read was lost) keeps its bare id and no note.
    const category = chosen(en, "category");
    expect(category).not.toContain("Variant v-1");
    expect(category).not.toContain("Names of variants saved earlier");
  });
});

describe("the report", () => {
  it("formats every count and amount exactly above the safe integer range, refunds apart and labelled", () => {
    const html = renderInRouter(
      <CouponReportView
        t={en}
        uiLocale="en"
        exponentOf={exponentOf}
        state={{ status: "ready", data: reportFixture() }}
        onRetry={noop}
      />,
    ).replace(/\u00a0/g, " ");
    expect(html).toContain("9,100,000,000,000,001");
    expect(html).toContain("9,100,000,000,000,003");
    expect(html).toContain("UAH 91,000,000,000,000.01");
    expect(html).toContain("UAH 91,000,000,000,000.00");
    // The value Number() would have printed is never there.
    expect(html).not.toContain("9,100,000,000,000,000 ");
    expect(html).toContain("Refunds on these orders (not attributed to the discount)");
    expect(html).toContain("UAH 5.00");
  });

  it("names a coupon whose row no longer exists", () => {
    const report = reportFixture();
    const gone = {
      ...report,
      rows: report.rows.map((row) => ({ ...row, code: null, deleted: true })),
      refunds: [],
    };
    const html = renderInRouter(
      <CouponReportView
        t={en}
        uiLocale="en"
        exponentOf={exponentOf}
        state={{ status: "ready", data: gone }}
        onRetry={noop}
      />,
    );
    expect(html).toContain("Promo code no longer exists");
    expect(html).toContain("No refund on these orders.");
  });
});

describe("the uses of a coupon", () => {
  it("lists the orders with their use state as text and links each order", () => {
    const html = renderInRouter(
      <CouponUsesView
        t={en}
        uiLocale="en"
        exponentOf={exponentOf}
        page={1}
        onPage={noop}
        onRetry={noop}
        state={{
          status: "ready",
          data: {
            items: [
              {
                orderId: "11111111-1111-4111-8111-111111111111",
                orderNumber: "FX-1001",
                placedAt: "2026-11-30T10:00:00.000Z",
                orderStatus: "paid",
                state: "paid",
                revision: 2,
                currency: "UAH",
                merchandiseSavings: 1000,
                shippingSavings: 0,
                savings: 1000,
              },
            ],
            total: 1,
            page: 1,
            limit: 20,
          },
        }}
      />,
    ).replace(/\u00a0/g, " ");
    expect(html).toContain('href="/admin-ui/orders/11111111-1111-4111-8111-111111111111"');
    expect(html).toContain("FX-1001");
    expect(html).toContain("UAH 10.00");
    expect(html).toContain("Orders: 1");
  });
});
