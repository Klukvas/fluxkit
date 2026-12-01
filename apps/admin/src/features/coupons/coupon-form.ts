import { jsonEqual } from "../../lib/diff-for-patch";
import { amountToInputText, parseMoneyInput } from "../../lib/money-input";
import { issue, type FormIssues } from "../../areas/catalog-dictionaries/form-rules";
import type {
  AdminCoupon,
  CouponCurrencyTerms,
  CouponScope,
  CouponType,
  CreateCouponBody,
  UpdateCouponBody,
} from "./coupon-api";
import { basisPointsToPercentText, parsePercentInput } from "./coupon-percent";
import {
  COUPON_CODE_PATTERN,
  MAX_COUPON_LIMIT,
  MAX_COUPON_TARGETS,
  normalizeCode,
} from "./coupon-rules";
import { couponInputFromIso, readCouponDate } from "./coupon-time";

/*
 * The coupon editor as data (pure, tested without React): the typed values, the local checks, and the request bodies. Every
 * number is read from its text without floating point (percent through basis points, money through minor units by the
 * currency's exponent); dates are the browser zone's wall clock, sent as UTC. The issue paths equal the API's `errors[].path`
 * (`basisPoints`, `targets`, `currencies.1.fixedAmount`), so a server refusal lands on the same field.
 */

export interface CurrencyRowValues {
  currency: string;
  fixedAmount: string;
  minimumSubtotal: string;
}

export interface CouponFormValues {
  code: string;
  type: CouponType;
  /** The percent as typed (percentage codes only). */
  percent: string;
  scope: CouponScope;
  /** Catalog ids of the scope (none for `order`), removed ones included until taken out. */
  targets: readonly string[];
  allowSaleItems: boolean;
  /** `datetime-local` text in the browser's zone; `""` for no bound. */
  startsAt: string;
  endsAt: string;
  totalLimit: string;
  perCustomerLimit: string;
  currencies: readonly CurrencyRowValues[];
}

export interface CouponFormContext {
  timeZone: string;
  /** The exponent of a currency (`GET /admin/config`; `exponentOf` of `lib/currency-exponent.ts`). */
  exponentOf: (currency: string) => number;
}

/** The terms the API receives, parsed from the values. */
export interface CouponTerms {
  basisPoints: number | null;
  scope: CouponScope;
  targets: string[];
  allowSaleItems: boolean;
  startsAt: string | null;
  endsAt: string | null;
  totalLimit: number | null;
  perCustomerLimit: number | null;
  currencies: CouponCurrencyTerms[];
}

export type ParsedCouponForm = { ok: true; terms: CouponTerms } | { ok: false; issues: FormIssues };

export function emptyCouponForm(): CouponFormValues {
  return {
    code: "",
    type: "percentage",
    percent: "",
    scope: "order",
    targets: [],
    allowSaleItems: false,
    startsAt: "",
    endsAt: "",
    totalLimit: "",
    perCustomerLimit: "",
    currencies: [],
  };
}

const limitText = (value: number | null): string => (value === null ? "" : String(value));

export function couponFormFrom(coupon: AdminCoupon, context: CouponFormContext): CouponFormValues {
  const money = (amount: number | null, currency: string) =>
    amount === null ? "" : amountToInputText(amount, context.exponentOf(currency));
  return {
    code: coupon.code,
    type: coupon.type,
    percent: coupon.basisPoints === null ? "" : basisPointsToPercentText(coupon.basisPoints),
    scope: coupon.scope,
    targets: coupon.targets.map((target) => target.id),
    allowSaleItems: coupon.allowSaleItems,
    startsAt: couponInputFromIso(coupon.startsAt, context.timeZone),
    endsAt: couponInputFromIso(coupon.endsAt, context.timeZone),
    totalLimit: limitText(coupon.totalLimit),
    perCustomerLimit: limitText(coupon.perCustomerLimit),
    currencies: coupon.currencies.map((row) => ({
      currency: row.currency,
      fixedAmount: money(row.fixedAmount, row.currency),
      minimumSubtotal: money(row.minimumSubtotal, row.currency),
    })),
  };
}

/**
 * A type change (create only; the API keeps a coupon's type for ever): free shipping is whole-order only; a fixed code needs
 * an amount per currency, so the shop currency is listed when no currency is.
 */
export function withType(
  values: CouponFormValues,
  type: CouponType,
  shopCurrency: string,
): CouponFormValues {
  if (type === "free_shipping") return { ...values, type, scope: "order", targets: [] };
  if (type === "fixed" && values.currencies.length === 0) {
    return {
      ...values,
      type,
      currencies: [{ currency: shopCurrency, fixedAmount: "", minimumSubtotal: "" }],
    };
  }
  return { ...values, type };
}

/** The targets belong to one scope: another scope starts with none. */
export function withScope(values: CouponFormValues, scope: CouponScope): CouponFormValues {
  return scope === values.scope ? values : { ...values, scope, targets: [] };
}

function parseLimit(text: string): number | null | "invalid" {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  // At most ten digits before any conversion: no huge number is ever built.
  if (!/^[0-9]{1,10}$/.test(trimmed)) return "invalid";
  const value = Number(trimmed);
  return value >= 1 && value <= MAX_COUPON_LIMIT ? value : "invalid";
}

type MoneyField = "fixedAmount" | "minimumSubtotal";

/** A money cell: `null` when empty, minor units, or the issue key. */
function parseMoneyCell(text: string, exponent: number): number | null | { key: string } {
  if (text.trim() === "") return null;
  const parsed = parseMoneyInput(text, exponent);
  return parsed.ok ? parsed.amount : { key: `features.coupons.money.${parsed.reason}` };
}

function parseCurrencies(
  values: CouponFormValues,
  context: CouponFormContext,
  issues: FormIssues,
): CouponCurrencyTerms[] {
  const fixed = values.type === "fixed";
  const seen = new Set<string>();
  if (fixed && values.currencies.length === 0) {
    issues["currencies"] = issue("features.coupons.reason.fixed_currency_required");
  }
  return values.currencies.map((row, index) => {
    const path = (field: string) => `currencies.${String(index)}.${field}`;
    if (seen.has(row.currency)) {
      issues[path("currency")] = issue("features.coupons.reason.currency_duplicate");
    }
    seen.add(row.currency);
    const exponent = context.exponentOf(row.currency);
    const cells: Record<MoneyField, number | null> = { fixedAmount: null, minimumSubtotal: null };
    for (const field of ["fixedAmount", "minimumSubtotal"] as const) {
      if (field === "fixedAmount" && !fixed) continue;
      const cell = parseMoneyCell(row[field], exponent);
      if (cell !== null && typeof cell === "object") issues[path(field)] = issue(cell.key);
      else cells[field] = cell;
    }
    if (fixed && issues[path("fixedAmount")] === undefined) {
      if (cells.fixedAmount === null) {
        issues[path("fixedAmount")] = issue("features.coupons.reason.fixed_amount_required");
      } else if (cells.fixedAmount === 0) {
        issues[path("fixedAmount")] = issue("features.coupons.reason.fixed_amount_range");
      }
    }
    if (!fixed && cells.minimumSubtotal === null && issues[path("minimumSubtotal")] === undefined) {
      issues[path("minimumSubtotal")] = issue("features.coupons.reason.currency_terms_empty");
    }
    return { currency: row.currency, ...cells };
  });
}

function parseDates(
  values: CouponFormValues,
  context: CouponFormContext,
  issues: FormIssues,
): { startsAt: string | null; endsAt: string | null } {
  const start = readCouponDate(values.startsAt, context.timeZone);
  const end = readCouponDate(values.endsAt, context.timeZone);
  if (start.kind === "invalid") issues["startsAt"] = issue("features.coupons.form.dateInvalid");
  if (end.kind === "invalid") issues["endsAt"] = issue("features.coupons.form.dateInvalid");
  const startsAt = start.kind === "instant" ? start.iso : null;
  const endsAt = end.kind === "instant" ? end.iso : null;
  if (startsAt !== null && endsAt !== null && Date.parse(endsAt) <= Date.parse(startsAt)) {
    issues["endsAt"] = issue("features.coupons.reason.dates_order");
  }
  return { startsAt, endsAt };
}

/** The local checks (the API checks again) and, when they pass, the terms to send. */
export function parseCouponForm(
  values: CouponFormValues,
  context: CouponFormContext,
): ParsedCouponForm {
  const issues: FormIssues = {};
  const code = normalizeCode(values.code);
  if (code === "") issues["code"] = issue("features.coupons.form.codeRequired");
  else if (!COUPON_CODE_PATTERN.test(code)) {
    issues["code"] = issue("features.coupons.reason.code_format");
  }
  let basisPoints: number | null = null;
  if (values.type === "percentage") {
    const percent = parsePercentInput(values.percent);
    if (percent.ok) basisPoints = percent.basisPoints;
    else issues["basisPoints"] = issue(`features.coupons.percent.${percent.reason}`);
  }
  if (values.type === "free_shipping" && values.scope !== "order") {
    issues["scope"] = issue("features.coupons.reason.free_shipping_order_scope");
  }
  if (values.scope !== "order" && values.targets.length === 0) {
    issues["targets"] = issue("features.coupons.reason.targets_required");
  } else if (values.targets.length > MAX_COUPON_TARGETS) {
    issues["targets"] = issue("features.coupons.reason.targets_too_many");
  }
  const dates = parseDates(values, context, issues);
  const totalLimit = parseLimit(values.totalLimit);
  const perCustomerLimit = parseLimit(values.perCustomerLimit);
  for (const [field, limit] of [
    ["totalLimit", totalLimit],
    ["perCustomerLimit", perCustomerLimit],
  ] as const) {
    if (limit === "invalid") issues[field] = issue("features.coupons.reason.limit_range");
  }
  const currencies = parseCurrencies(values, context, issues);
  if (Object.keys(issues).length > 0) return { ok: false, issues };
  return {
    ok: true,
    terms: {
      basisPoints,
      scope: values.scope,
      targets: values.scope === "order" ? [] : [...values.targets],
      allowSaleItems: values.allowSaleItems,
      ...dates,
      totalLimit: totalLimit === "invalid" ? null : totalLimit,
      perCustomerLimit: perCustomerLimit === "invalid" ? null : perCustomerLimit,
      currencies,
    },
  };
}

/** `POST /admin/coupons`: the code as typed (the API trims and upper-cases it) and every term; never `active`. */
export function couponCreateBody(values: CouponFormValues, terms: CouponTerms): CreateCouponBody {
  return { code: values.code.trim(), type: values.type, ...terms };
}

function termsOf(values: CouponFormValues, context: CouponFormContext): CouponTerms {
  const parsed = parseCouponForm(values, context);
  if (!parsed.ok) throw new Error("A PATCH is built from checked values only.");
  return parsed.terms;
}

/**
 * `PATCH /admin/coupons/{id}`: the revision last read and what changed since `initial` (the stored coupon's values).
 * Both sides are parsed the same way, so an untouched date (whose stored seconds the field cannot show) is not sent. A
 * scope change carries the new scope's targets (the API requires them); `targets` and `currencies` replace whole sets.
 * The code and the type never change after creation and are never sent.
 */
export function couponPatchBody(
  initial: CouponFormValues,
  values: CouponFormValues,
  context: CouponFormContext,
  revision: number,
): UpdateCouponBody {
  const before = termsOf(initial, context);
  const after = termsOf(values, context);
  const body: UpdateCouponBody = { revision };
  const changed = <K extends keyof CouponTerms>(key: K) => !jsonEqual(before[key], after[key]);
  if (changed("basisPoints")) body.basisPoints = after.basisPoints;
  if (changed("scope")) {
    body.scope = after.scope;
    body.targets = after.targets;
  } else if (changed("targets")) body.targets = after.targets;
  if (changed("allowSaleItems")) body.allowSaleItems = after.allowSaleItems;
  if (changed("startsAt")) body.startsAt = after.startsAt;
  if (changed("endsAt")) body.endsAt = after.endsAt;
  if (changed("totalLimit")) body.totalLimit = after.totalLimit;
  if (changed("perCustomerLimit")) body.perCustomerLimit = after.perCustomerLimit;
  if (changed("currencies")) body.currencies = after.currencies;
  return body;
}
