import { describe, expect, it } from "vitest";
import type { Money } from "../pricing/money.js";
import {
  COD_PAYOUT_REFERENCE_MAX_LENGTH,
  COD_SETTLEMENT_REFUSALS,
  canonicalPayoutReference,
  decideCodSettlement,
  type CodPayoutLine,
  type CodSettlementInput,
} from "./cod-payout.js";

const uah = (amount: number): Money => ({ amount, currency: "UAH" });
/** A request value the API did not validate yet: any shape may arrive. */
const loose = (value: unknown): Money => value as Money;

const input = (overrides: Partial<CodSettlementInput> = {}): CodSettlementInput => ({
  orderTotal: uah(125_050),
  payoutReference: "NP-2026-11-30/0042",
  gross: uah(125_050),
  ...overrides,
});

const line = (overrides: Partial<CodPayoutLine> = {}): CodPayoutLine => ({
  payoutReference: "NP-2026-11-30/0042",
  gross: uah(125_050),
  net: null,
  ...overrides,
});

const COMPOSED = "café-17";
const DECOMPOSED = "café-17";

describe("canonicalPayoutReference (ADR 0063 §4)", () => {
  it("trims, keeps the case and the inner spaces", () => {
    expect(canonicalPayoutReference("  Batch 17-a\t")).toEqual({
      ok: true,
      reference: "Batch 17-a",
    });
    expect(canonicalPayoutReference("AbC")).toEqual({ ok: true, reference: "AbC" });
  });

  it("brings composed and decomposed characters to the same NFC text", () => {
    const composed = canonicalPayoutReference(COMPOSED);
    const decomposed = canonicalPayoutReference(DECOMPOSED);
    expect(composed).toEqual({ ok: true, reference: COMPOSED });
    expect(decomposed).toEqual(composed);
  });

  it("accepts 1 and 128 characters (code points), refuses 129", () => {
    expect(COD_PAYOUT_REFERENCE_MAX_LENGTH).toBe(128);
    expect(canonicalPayoutReference("x").ok).toBe(true);
    expect(canonicalPayoutReference("x".repeat(128)).ok).toBe(true);
    expect(canonicalPayoutReference("\u{1F4E6}".repeat(128)).ok).toBe(true);
    expect(canonicalPayoutReference("x".repeat(129))).toEqual({
      ok: false,
      reason: "invalid_payout_reference",
    });
    expect(canonicalPayoutReference(` ${"x".repeat(128)} `).ok).toBe(true);
  });

  it("counts the length after NFC, so a decomposed text that composes to 128 fits", () => {
    expect(canonicalPayoutReference("é".repeat(128))).toEqual({
      ok: true,
      reference: "é".repeat(128),
    });
  });

  it("refuses empty, white-space-only, control and invisible characters, and non-strings", () => {
    for (const raw of [
      "",
      "   ",
      "\t\n",
      "REF\u0000-1",
      "REF\n1",
      "REF\u007f",
      "REF\u0085",
      "REF​1",
      " ",
      "REF X",
      "\ud800",
      7,
      null,
      undefined,
      {},
    ]) {
      expect(canonicalPayoutReference(raw), JSON.stringify(raw)).toEqual({
        ok: false,
        reason: "invalid_payout_reference",
      });
    }
  });

  it("accepts letters, digits, punctuation, symbols and the ASCII space only", () => {
    for (const raw of ["Виплата 17/б", "NP#2026-11-30 (batch)", "Ref \u{1F4E6} €5", "Ⅻ-٣"]) {
      expect(canonicalPayoutReference(raw), raw).toEqual({ ok: true, reference: raw });
    }
  });

  it("refuses non-ASCII spaces, combining and variation marks, private-use, unassigned and blank fillers", () => {
    const refusedCodePoints = [
      0x00a0, // no-break space
      0x2007, // figure space
      0x202f, // narrow no-break space
      0x3000, // ideographic space
      0x034f, // combining grapheme joiner
      0xfe00, // variation selector 1
      0xfe0f, // variation selector 16
      0x115f, // Hangul choseong filler (Lo, renders blank)
      0x1160, // Hangul jungseong filler (Lo, renders blank)
      0x3164, // Hangul filler (Lo, renders blank)
      0xffa0, // halfwidth Hangul filler (Lo, renders blank)
      0x2800, // braille pattern blank (So, renders blank)
      0xe000, // private use
      0x0378, // unassigned
    ];
    for (const codePoint of refusedCodePoints) {
      const raw = `REF${String.fromCodePoint(codePoint)}1`;
      expect(canonicalPayoutReference(raw), codePoint.toString(16)).toEqual({
        ok: false,
        reason: "invalid_payout_reference",
      });
    }
  });

  it("returns frozen answers", () => {
    expect(Object.isFrozen(canonicalPayoutReference("A"))).toBe(true);
    expect(Object.isFrozen(canonicalPayoutReference(""))).toBe(true);
  });
});

describe("decideCodSettlement (ADR 0063 §3, §4 and its review)", () => {
  it("lists its refusals as a frozen tuple", () => {
    expect([...COD_SETTLEMENT_REFUSALS]).toEqual([
      "invalid_payout_reference",
      "invalid_amount",
      "currency_mismatch",
      "amount_below_total",
      "amount_above_total",
      "invalid_net_amount",
      "cod_payout_conflict",
    ]);
    expect(Object.isFrozen(COD_SETTLEMENT_REFUSALS)).toBe(true);
  });

  it("settles a gross equal to the order total, with the canonical reference and no net", () => {
    const decision = decideCodSettlement(input({ payoutReference: "  NP-2026-11-30/0042 " }));
    expect(decision).toEqual({ ok: true, replay: false, line: line() });
    expect(Object.isFrozen(decision)).toBe(true);
    expect(decision.ok && Object.isFrozen(decision.line)).toBe(true);
  });

  it("keeps a net from 0 up to the gross: a carrier fee never makes the order underpaid", () => {
    for (const net of [0, 1, 122_549, 125_050]) {
      expect(decideCodSettlement(input({ net: uah(net) })), String(net)).toEqual({
        ok: true,
        replay: false,
        line: line({ net: uah(net) }),
      });
    }
    expect(decideCodSettlement(input({ net: null }))).toEqual({
      ok: true,
      replay: false,
      line: line(),
    });
  });

  it("refuses a partial payout (0 < gross < total) as amount_below_total: not settlement", () => {
    for (const gross of [1, 125_049]) {
      expect(decideCodSettlement(input({ gross: uah(gross) })), String(gross)).toEqual({
        ok: false,
        reason: "amount_below_total",
      });
    }
  });

  it("refuses a surplus payout (gross > total) as amount_above_total", () => {
    for (const gross of [125_051, 250_100]) {
      expect(decideCodSettlement(input({ gross: uah(gross) })), String(gross)).toEqual({
        ok: false,
        reason: "amount_above_total",
      });
    }
  });

  it("refuses a gross that is not a positive, whole, safe number of minor units", () => {
    for (const amount of [
      0,
      -1,
      -125_050,
      1250.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      "125050",
      null,
    ]) {
      expect(
        decideCodSettlement(input({ gross: loose({ amount, currency: "UAH" }) })),
        String(amount),
      ).toEqual({ ok: false, reason: "invalid_amount" });
    }
    for (const gross of [null, undefined, 125_050, "125050"]) {
      expect(decideCodSettlement(input({ gross: loose(gross) })), String(gross)).toEqual({
        ok: false,
        reason: "invalid_amount",
      });
    }
  });

  it("refuses a gross or net in a currency other than the order currency (one currency)", () => {
    for (const currency of ["EUR", "uah", "", "XXX"]) {
      expect(
        decideCodSettlement(input({ gross: loose({ amount: 125_050, currency }) })),
        currency,
      ).toEqual({ ok: false, reason: "currency_mismatch" });
      expect(
        decideCodSettlement(input({ net: loose({ amount: 100, currency }) })),
        `net ${currency}`,
      ).toEqual({ ok: false, reason: "currency_mismatch" });
    }
  });

  it("refuses a net above the gross, negative, fractional or unsafe", () => {
    for (const amount of [125_051, -1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "100"]) {
      expect(
        decideCodSettlement(input({ net: loose({ amount, currency: "UAH" }) })),
        String(amount),
      ).toEqual({ ok: false, reason: "invalid_net_amount" });
    }
    expect(decideCodSettlement(input({ net: loose(100) }))).toEqual({
      ok: false,
      reason: "invalid_net_amount",
    });
  });

  it("refuses a malformed payout reference", () => {
    expect(decideCodSettlement(input({ payoutReference: "x".repeat(129) }))).toEqual({
      ok: false,
      reason: "invalid_payout_reference",
    });
    expect(decideCodSettlement(input({ payoutReference: "  " }))).toEqual({
      ok: false,
      reason: "invalid_payout_reference",
    });
  });

  it("answers a replay of the stored line with the same reference, gross and net", () => {
    expect(decideCodSettlement(input({ existing: line() }))).toEqual({
      ok: true,
      replay: true,
      line: line(),
    });
    expect(
      decideCodSettlement(input({ net: uah(120_000), existing: line({ net: uah(120_000) }) })),
    ).toEqual({ ok: true, replay: true, line: line({ net: uah(120_000) }) });
  });

  it("an omitted net equals a stored null net", () => {
    expect(decideCodSettlement(input({ net: undefined, existing: line({ net: null }) }))).toEqual({
      ok: true,
      replay: true,
      line: line(),
    });
  });

  it("matches a replay on the canonical reference: spaces and NFC form do not matter", () => {
    const stored = line({ payoutReference: COMPOSED });
    expect(
      decideCodSettlement(input({ payoutReference: ` ${DECOMPOSED} `, existing: stored })),
    ).toEqual({ ok: true, replay: true, line: stored });
  });

  it("refuses any difference from the stored line (cod_payout_conflict)", () => {
    const conflicts: Partial<CodSettlementInput>[] = [
      { payoutReference: "NP-2026-11-30/0043" },
      { payoutReference: "np-2026-11-30/0042" },
      { net: uah(120_000) },
      { net: uah(0) },
    ];
    for (const overrides of conflicts) {
      expect(
        decideCodSettlement(input({ ...overrides, existing: line() })),
        JSON.stringify(overrides),
      ).toEqual({ ok: false, reason: "cod_payout_conflict" });
    }
  });

  it("a stored net with an omitted or different net is a conflict", () => {
    const stored = line({ net: uah(120_000) });
    expect(decideCodSettlement(input({ existing: stored }))).toEqual({
      ok: false,
      reason: "cod_payout_conflict",
    });
    expect(decideCodSettlement(input({ net: uah(120_001), existing: stored }))).toEqual({
      ok: false,
      reason: "cod_payout_conflict",
    });
  });

  it("with a stored line, any other gross, currency or net is a conflict, not a request refusal", () => {
    const requests: Partial<CodSettlementInput>[] = [
      { gross: uah(1) },
      { gross: uah(125_049) },
      { gross: uah(125_051) },
      { gross: uah(0) },
      { gross: loose({ amount: 125_050, currency: "EUR" }) },
      { gross: loose({ amount: "125050", currency: "UAH" }) },
      { gross: loose(null) },
      { net: uah(125_051) },
      { net: loose({ amount: 100, currency: "EUR" }) },
      { net: loose(100) },
    ];
    for (const overrides of requests) {
      expect(
        decideCodSettlement(input({ ...overrides, existing: line() })),
        JSON.stringify(overrides),
      ).toEqual({ ok: false, reason: "cod_payout_conflict" });
    }
  });

  it("with a stored line, a malformed reference is still invalid_payout_reference first", () => {
    for (const payoutReference of ["", "  ", "x".repeat(129), "REF\u200b1"]) {
      expect(
        decideCodSettlement(input({ payoutReference, gross: uah(1), existing: line() })),
        payoutReference,
      ).toEqual({ ok: false, reason: "invalid_payout_reference" });
    }
  });

  it("a replay is compared with the stored line, not with the order total", () => {
    // The stored line is what settled the order; the replay answers it even if the total read now differs.
    expect(decideCodSettlement(input({ orderTotal: uah(99_999), existing: line() }))).toEqual({
      ok: true,
      replay: true,
      line: line(),
    });
  });

  it("treats a corrupt order total or stored line as a bug (RangeError)", () => {
    for (const amount of [0, -1, 10.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
      expect(() => decideCodSettlement(input({ orderTotal: uah(amount) })), String(amount)).toThrow(
        RangeError,
      );
    }
    expect(() =>
      decideCodSettlement(input({ orderTotal: loose({ amount: 125_050, currency: "XXX" }) })),
    ).toThrow(RangeError);
    const corrupt: CodPayoutLine[] = [
      line({ payoutReference: " padded " }),
      line({ payoutReference: DECOMPOSED }),
      line({ gross: uah(1.5) }),
      line({ gross: uah(0) }),
      line({ net: uah(-1) }),
      line({ net: uah(125_051) }),
      line({ net: loose({ amount: 1, currency: "EUR" }) }),
      line({ gross: loose({ amount: 125_050, currency: "XXX" }) }),
    ];
    for (const existing of corrupt) {
      expect(() => decideCodSettlement(input({ existing })), JSON.stringify(existing)).toThrow(
        RangeError,
      );
    }
  });

  it("does not change its input", () => {
    const existing = Object.freeze({ ...line(), gross: Object.freeze(uah(125_050)) });
    const request = Object.freeze(input({ existing, gross: Object.freeze(uah(125_050)) }));
    expect(decideCodSettlement(request)).toEqual({ ok: true, replay: true, line: line() });
  });
});
