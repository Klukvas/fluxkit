import type { AdminShipment } from "@fluxkit/api-client";
import {
  CARRIER_REFERENCE_PATTERN,
  COD_PAYOUT_REFERENCE_MAX_LENGTH as CORE_MAX,
  canonicalPayoutReference,
} from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import {
  COD_PAYOUT_REFERENCE_MAX_LENGTH,
  EMPTY_CLOSE,
  EMPTY_MANUAL_WAYBILL,
  MANUAL_WAYBILL_NUMBER_PATTERN,
  checkPayoutReference,
  evidenceRequired,
  grossDiffersFromTotal,
  planClosure,
  planConfirmAbsent,
  planManualWaybill,
  planNote,
  planSettlement,
  settleDefaults,
  settleValuesForRetry,
} from "./cod-forms";

const order = { total: { amount: 3998, currency: "UAH" }, currency: "UAH" };

describe("planManualWaybill", () => {
  it("starts empty and checks the number and typed amount independently", () => {
    expect(EMPTY_MANUAL_WAYBILL).toEqual({ trackingNumber: "", codAmount: "" });
    expect(planManualWaybill(EMPTY_MANUAL_WAYBILL, "UAH", 2)).toMatchObject({
      ok: false,
      issues: {
        trackingNumber: { key: "errors.reason.required" },
        codAmount: { key: "shipment.money.empty" },
      },
    });
    expect(
      planManualWaybill({ trackingNumber: "contains spaces", codAmount: "39.998" }, "UAH", 2),
    ).toMatchObject({
      ok: false,
      issues: {
        trackingNumber: { key: "shipment.manual.numberFormat" },
        codAmount: { key: "shipment.money.too_many_decimals" },
      },
    });
    expect(MANUAL_WAYBILL_NUMBER_PATTERN).toEqual(CARRIER_REFERENCE_PATTERN);
  });

  it("trims the number and sends the amount exactly as entered, leaving the match to the API", () => {
    expect(
      planManualWaybill({ trackingNumber: "  WAY-123_4 ", codAmount: "39.97" }, "UAH", 2),
    ).toEqual({
      ok: true,
      body: { trackingNumber: "WAY-123_4", codAmount: { amount: 3997, currency: "UAH" } },
    });
  });
});

describe("checkPayoutReference (core's canonicalPayoutReference, copied)", () => {
  const samples = [
    "",
    "   ",
    "PAY-2026/11 #42",
    "  trimmed  ",
    "Виплата №7",
    "é", // decomposed: NFC makes it one letter
    "à̀",
    "tab\there",
    "zero​width",
    "nbsp space",
    "ㅤ",
    "blank⠀cell",
    "emoji ✓ €",
    "x".repeat(128),
    "x".repeat(129),
    "\u{1F600}".repeat(128),
    "line\nbreak",
  ];

  it("has core's limit", () => {
    expect(COD_PAYOUT_REFERENCE_MAX_LENGTH).toBe(CORE_MAX);
  });

  it("accepts and refuses exactly what core does, with the same stored text", () => {
    for (const sample of samples) {
      const core = canonicalPayoutReference(sample);
      const mine = checkPayoutReference(sample);
      expect(mine.ok, JSON.stringify(sample)).toBe(core.ok);
      if (mine.ok && core.ok) expect(mine.value).toBe(core.reference);
    }
  });

  it("names why: required, too long, or the character rule", () => {
    expect(checkPayoutReference("  ")).toEqual({ ok: false, issue: "required" });
    expect(checkPayoutReference("x".repeat(129))).toEqual({ ok: false, issue: "too_long" });
    expect(checkPayoutReference("a​b")).toEqual({
      ok: false,
      issue: "invalid_payout_reference",
    });
  });
});

describe("planSettlement", () => {
  const values = { reference: " PAY-1 ", gross: "39.98", net: "" };

  it("prefills the gross with the order total", () => {
    expect(settleDefaults(order, 2)).toEqual({ reference: "", gross: "39.98", net: "" });
  });

  it("sends the canonical reference and integer minor units; an empty net is not sent", () => {
    expect(planSettlement(values, order, 2)).toEqual({
      ok: true,
      body: { payoutReference: "PAY-1", gross: { amount: 3998, currency: "UAH" } },
    });
    expect(planSettlement({ ...values, net: "37.50" }, order, 2)).toEqual({
      ok: true,
      body: {
        payoutReference: "PAY-1",
        gross: { amount: 3998, currency: "UAH" },
        net: { amount: 3750, currency: "UAH" },
      },
    });
    expect(planSettlement({ ...values, net: "0" }, order, 2)).toMatchObject({
      ok: true,
      body: { net: { amount: 0, currency: "UAH" } },
    });
  });

  it("refuses an empty or malformed reference, a zero or malformed gross, a malformed net and a net above the gross", () => {
    const issues = (patch: Partial<typeof values>) => {
      const plan = planSettlement({ ...values, ...patch }, order, 2);
      return plan.ok ? null : plan.issues;
    };
    expect(issues({ reference: "" })).toEqual({ payoutReference: { key: "order.field.required" } });
    expect(issues({ reference: "a​b" })).toEqual({
      payoutReference: { key: "order.field.invalid_payout_reference" },
    });
    expect(issues({ gross: "0" })).toEqual({ gross: { key: "order.field.not_positive" } });
    expect(issues({ gross: "39,98" })).toEqual({
      gross: { key: "shipment.money.comma_separator", values: { decimals: 2 } },
    });
    expect(issues({ net: "1.234" })).toEqual({
      net: { key: "shipment.money.too_many_decimals", values: { decimals: 2 } },
    });
    expect(issues({ net: "39.99" })).toEqual({ net: { key: "order.field.net_above_gross" } });
  });

  it("lets a gross other than the total through (the API records a partial payout) and says so", () => {
    expect(planSettlement({ ...values, gross: "20" }, order, 2).ok).toBe(true);
    expect(grossDiffersFromTotal({ ...values, gross: "20" }, order, 2)).toBe(true);
    expect(grossDiffersFromTotal(values, order, 2)).toBe(false);
    expect(grossDiffersFromTotal({ ...values, gross: "x" }, order, 2)).toBe(false);
  });

  it("keeps what was sent after a lost answer", () => {
    expect(
      settleValuesForRetry(
        {
          payoutReference: "PAY-1",
          gross: { amount: 3998, currency: "UAH" },
          net: { amount: 3750, currency: "UAH" },
        },
        2,
      ),
    ).toEqual({ reference: "PAY-1", gross: "39.98", net: "37.50" });
  });
});

describe("planClosure", () => {
  const shipment = (status: AdminShipment["status"]) =>
    ({ id: "s1", status }) as unknown as AdminShipment;
  const pinned = (status: AdminShipment["status"]) => ({
    codShipmentId: "s1",
    shipments: [shipment(status)],
  });

  it("asks for the carrier's confirmation for lost always, for returned unless the waybill shows the return", () => {
    expect(evidenceRequired("lost", pinned("returned"))).toBe(true);
    expect(evidenceRequired("returned", pinned("delivered"))).toBe(true);
    expect(evidenceRequired("returned", pinned("returning"))).toBe(false);
    expect(evidenceRequired("returned", pinned("returned"))).toBe(false);
    expect(evidenceRequired("returned", { codShipmentId: null, shipments: [] })).toBe(true);
    expect(evidenceRequired("", pinned("delivered"))).toBe(false);
  });

  it("builds the body and leaves out an empty evidence", () => {
    expect(
      planClosure(
        { disposition: "returned", reason: " Refused ", evidence: "" },
        pinned("returned"),
      ),
    ).toEqual({ ok: true, body: { disposition: "returned", reason: "Refused" } });
    expect(
      planClosure(
        { disposition: "lost", reason: "Lost", evidence: " CLAIM-9 " },
        pinned("in_transit"),
      ),
    ).toEqual({
      ok: true,
      body: { disposition: "lost", reason: "Lost", evidenceReference: "CLAIM-9" },
    });
  });

  it("refuses a missing disposition, reason or required evidence, and a malformed optional evidence", () => {
    expect(planClosure(EMPTY_CLOSE, pinned("returned"))).toEqual({
      ok: false,
      issues: {
        disposition: { key: "order.field.required" },
        reason: { key: "order.field.required" },
      },
    });
    expect(
      planClosure({ disposition: "lost", reason: "x", evidence: "" }, pinned("returned")),
    ).toEqual({ ok: false, issues: { evidenceReference: { key: "order.field.required" } } });
    expect(
      planClosure(
        { disposition: "returned", reason: "x", evidence: "a\u0007b" },
        pinned("returned"),
      ),
    ).toEqual({
      ok: false,
      issues: { evidenceReference: { key: "order.field.invalid_characters" } },
    });
  });
});

describe("the one-text forms (resolve note, confirm-absent reason)", () => {
  it("trims and limits to 500 characters", () => {
    expect(planNote(" checked ")).toEqual({ ok: true, body: { note: "checked" } });
    expect(planConfirmAbsent(" none at carrier ")).toEqual({
      ok: true,
      body: { reason: "none at carrier" },
    });
    expect(planNote("")).toEqual({ ok: false, issue: { key: "order.field.required" } });
    expect(planConfirmAbsent("x".repeat(501))).toEqual({
      ok: false,
      issue: { key: "order.field.too_long" },
    });
  });
});
