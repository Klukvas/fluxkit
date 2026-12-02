import type { Cart } from "@fluxkit/api-client";
import { describe, expect, it } from "vitest";
import { clientFailure, type Failure } from "../../../../lib/failure";
import { cartLine, cartOf } from "../../../../lib/test-fixtures";
import {
  MAX_CODE_INPUT_LENGTH,
  canApply,
  canRemove,
  codeControlReducer,
  codeErrorOf,
  draftProblem,
  initialCodeControlState,
  type CodeControlState,
} from "./code-control-model";

const failure = (
  status: number | null,
  code: string | null,
  extra: Partial<Failure> = {},
): Failure => ({
  messageKey: code === null ? "errors.network" : `errors.${code}`,
  status,
  code,
  retryAfterSeconds: null,
  fieldErrors: [],
  ...extra,
});

const withLines = cartOf([cartLine("v1")]);
const emptyCart: Cart = { ...cartOf([]), itemCount: 0, purchasable: false };
const withCode: Cart = {
  ...withLines,
  discount: { source: "coupons", code: "SAVE10", status: "applied" },
};

describe("promo code control: errors (discounts plan 11)", () => {
  it("maps the generic refusal, a bad format, a 404 and a 429 with its wait to the feature's own texts", () => {
    expect(codeErrorOf(failure(409, "discount_unavailable"))).toEqual({
      messageKey: "features.coupons.error.unavailable",
      retryAfterSeconds: null,
      retryable: false,
    });
    expect(codeErrorOf(failure(400, "validation_failed"))).toEqual({
      messageKey: "features.coupons.error.format",
      retryAfterSeconds: null,
      retryable: false,
    });
    expect(codeErrorOf(failure(404, "not_found"))).toEqual({
      messageKey: "features.coupons.error.noCart",
      retryAfterSeconds: null,
      retryable: false,
    });
    expect(codeErrorOf(failure(429, "too_many_requests", { retryAfterSeconds: 42 }))).toEqual({
      messageKey: "features.coupons.error.tooMany",
      retryAfterSeconds: 42,
      retryable: false,
    });
  });

  it("offers a retry after a network failure, a timeout or a server error, and keeps the core text of anything else", () => {
    expect(codeErrorOf(failure(null, null))).toEqual({
      messageKey: "features.coupons.error.network",
      retryAfterSeconds: null,
      retryable: true,
    });
    expect(codeErrorOf(failure(null, null, { messageKey: "errors.timeout" }))).toMatchObject({
      messageKey: "features.coupons.error.network",
      retryable: true,
    });
    expect(codeErrorOf(failure(503, "service_unavailable"))).toEqual({
      messageKey: "errors.service_unavailable",
      retryAfterSeconds: null,
      retryable: true,
    });
    expect(codeErrorOf(failure(409, "rule_violation"))).toEqual({
      messageKey: "errors.rule_violation",
      retryAfterSeconds: null,
      retryable: false,
    });
  });

  it("refuses a blank code and an overlong input before any request (the server judges the format)", () => {
    expect(draftProblem("   ")).toEqual({
      messageKey: "features.coupons.error.required",
      retryAfterSeconds: null,
      retryable: false,
    });
    expect(draftProblem("x".repeat(MAX_CODE_INPUT_LENGTH + 1))?.messageKey).toBe(
      "features.coupons.error.format",
    );
    expect(draftProblem(" save10 ")).toBeNull();
    expect(draftProblem("ab")).toBeNull();
  });
});

describe("promo code control: the state machine", () => {
  const apply = { kind: "apply", code: "SAVE10" } as const;
  const remove = { kind: "remove" } as const;

  it("is busy for one action at a time; a success clears the field and announces the code the server applied", () => {
    let state = codeControlReducer(initialCodeControlState, { type: "edited", draft: " save10 " });
    state = codeControlReducer(state, { type: "started", action: apply });
    expect(state).toMatchObject({ busy: "apply", error: null, announcement: null });
    state = codeControlReducer(state, { type: "succeeded", action: apply, code: "SAVE10" });
    expect(state).toEqual<CodeControlState>({
      draft: "",
      busy: null,
      error: null,
      retry: null,
      announcement: { kind: "applied", code: "SAVE10" },
      wait: null,
    });
  });

  it("keeps what was typed after a failure (a failed replacement keeps the old code in the cart) and remembers a retryable action", () => {
    let state = codeControlReducer(initialCodeControlState, { type: "edited", draft: "NEXT20" });
    state = codeControlReducer(state, {
      type: "started",
      action: { kind: "apply", code: "NEXT20" },
    });
    state = codeControlReducer(state, {
      type: "failed",
      action: { kind: "apply", code: "NEXT20" },
      error: codeErrorOf(failure(409, "discount_unavailable")),
    });
    expect(state).toMatchObject({
      draft: "NEXT20",
      busy: null,
      retry: null,
      error: { messageKey: "features.coupons.error.unavailable" },
    });
    state = codeControlReducer(state, { type: "started", action: remove });
    state = codeControlReducer(state, {
      type: "failed",
      action: remove,
      error: codeErrorOf(failure(null, null)),
    });
    expect(state.retry).toEqual(remove);
    // Typing again ends the old message.
    expect(codeControlReducer(state, { type: "edited", draft: "N" })).toMatchObject({
      draft: "N",
      error: null,
      retry: null,
    });
  });

  it("announces a removal and keeps the draft the shopper may be typing", () => {
    let state = codeControlReducer(initialCodeControlState, { type: "edited", draft: "OTHER" });
    state = codeControlReducer(state, { type: "started", action: remove });
    state = codeControlReducer(state, { type: "succeeded", action: remove, code: null });
    expect(state).toMatchObject({ draft: "OTHER", busy: null, announcement: { kind: "removed" } });
  });

  it("ignores a second start while busy (no double submit)", () => {
    const busy = codeControlReducer(initialCodeControlState, { type: "started", action: apply });
    expect(codeControlReducer(busy, { type: "started", action: remove })).toBe(busy);
  });

  it("applies only with lines in the cart, a typed code, nothing in flight and the page not locked; removes only an applied code", () => {
    const typed = codeControlReducer(initialCodeControlState, { type: "edited", draft: "SAVE10" });
    expect(canApply(typed, withLines, false)).toBe(true);
    expect(canApply(typed, emptyCart, false)).toBe(false);
    expect(canApply(typed, null, false)).toBe(false);
    expect(canApply(typed, withLines, true)).toBe(false);
    expect(canApply(initialCodeControlState, withLines, false)).toBe(true);
    expect(
      canApply(codeControlReducer(typed, { type: "started", action: apply }), withLines, false),
    ).toBe(false);
    expect(canRemove(initialCodeControlState, withCode, false)).toBe(true);
    expect(canRemove(initialCodeControlState, withLines, false)).toBe(false);
    expect(canRemove(initialCodeControlState, withCode, true)).toBe(false);
    expect(
      canRemove(codeControlReducer(typed, { type: "started", action: apply }), withCode, false),
    ).toBe(false);
  });

  it("keeps Apply disabled for the Retry-After wait of a 429 (typing does not end it) and enables it when the wait ends", () => {
    const typed = codeControlReducer(initialCodeControlState, { type: "edited", draft: "SAVE10" });
    const started = codeControlReducer(typed, { type: "started", action: apply });
    const limited = codeControlReducer(started, {
      type: "failed",
      action: apply,
      error: codeErrorOf(failure(429, "too_many_requests", { retryAfterSeconds: 42 })),
    });
    expect(limited.wait).toEqual({ kind: "apply", seconds: 42 });
    expect(canApply(limited, withLines, false)).toBe(false);
    // Remove has its own window: a wait of Apply does not block it.
    expect(canRemove(limited, withCode, false)).toBe(true);
    const retyped = codeControlReducer(limited, { type: "edited", draft: "SAVE20" });
    expect(retyped).toMatchObject({
      draft: "SAVE20",
      wait: { kind: "apply", seconds: 42 },
      error: { messageKey: "features.coupons.error.tooMany", retryAfterSeconds: 42 },
    });
    expect(canApply(retyped, withLines, false)).toBe(false);
    const ended = codeControlReducer(retyped, { type: "waitEnded", wait: retyped.wait });
    expect(ended).toMatchObject({ draft: "SAVE20", wait: null, error: null });
    expect(canApply(ended, withLines, false)).toBe(true);
  });

  it("a timer of an older wait does not end a newer one; a 429 without Retry-After starts no wait", () => {
    const first = codeControlReducer(initialCodeControlState, {
      type: "failed",
      action: apply,
      error: codeErrorOf(failure(429, "too_many_requests", { retryAfterSeconds: 5 })),
    });
    const second = codeControlReducer(first, {
      type: "failed",
      action: apply,
      error: codeErrorOf(failure(429, "too_many_requests", { retryAfterSeconds: 30 })),
    });
    expect(codeControlReducer(second, { type: "waitEnded", wait: first.wait })).toBe(second);
    const noHeader = codeControlReducer(initialCodeControlState, {
      type: "failed",
      action: apply,
      error: codeErrorOf(failure(429, "too_many_requests")),
    });
    expect(noHeader.wait).toBeNull();
    expect(canApply(noHeader, withLines, false)).toBe(true);
  });

  it("keeps Remove disabled for the wait of a refused removal", () => {
    const limited = codeControlReducer(initialCodeControlState, {
      type: "failed",
      action: remove,
      error: codeErrorOf(failure(429, "too_many_requests", { retryAfterSeconds: 9 })),
    });
    expect(canRemove(limited, withCode, false)).toBe(false);
    expect(canApply(limited, withLines, false)).toBe(true);
  });

  it("the client failure of a blank field is not mistaken for a network failure", () => {
    expect(codeErrorOf(clientFailure("features.coupons.error.required"))).toMatchObject({
      messageKey: "features.coupons.error.required",
      retryable: false,
    });
  });
});
