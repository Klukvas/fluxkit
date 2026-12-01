/**
 * The promo code control's decisions (discounts plan 11), pure: what the field may do now, how its own small state changes,
 * and which translated message a failed request shows. The cart (and with it the applied code and every amount) is the shared
 * cart store's, never kept here; this state holds only what the shopper typed, which action is in flight and its message.
 */
import type { Cart } from "@fluxkit/api-client";
import type { Failure } from "../../../../lib/failure";

/**
 * The longest input sent (the route's `code` is a string of at most 128 characters, `docs/api/features-coupons.md`); the
 * code pattern itself is the server's to judge (`400 validation_failed`).
 */
export const MAX_CODE_INPUT_LENGTH = 128;

export type CodeAction = { kind: "apply"; code: string } | { kind: "remove" };

export interface CodeError {
  /** A message key: the feature's own (`features.coupons.error.*`) or a core one (`errors.*`). */
  messageKey: string;
  /** The wait of a `429`, shown with the core `errors.retryAfter` plural. */
  retryAfterSeconds: number | null;
  /** The same action may simply be sent again ("Try again"): the request did not get an answer, or the server failed. */
  retryable: boolean;
}

export type CodeAnnouncement = { kind: "applied"; code: string } | { kind: "removed" };

/**
 * The wait a `429` asked for (`Retry-After`), per action: apply and remove have separate request windows
 * (`docs/api/features-coupons.md`). The control's timer ends it (`waitEnded` with this same object).
 */
export interface CodeWait {
  kind: CodeAction["kind"];
  seconds: number;
}

export interface CodeControlState {
  /** What the shopper typed (kept after a refusal, so a typo can be fixed). */
  draft: string;
  busy: CodeAction["kind"] | null;
  error: CodeError | null;
  /** The failed action "Try again" sends again; only for a retryable error. */
  retry: CodeAction | null;
  /** What the polite live region says after a success. */
  announcement: CodeAnnouncement | null;
  /** The running wait of a `429`: its action stays disabled until it ends. */
  wait: CodeWait | null;
}

export const initialCodeControlState: CodeControlState = {
  draft: "",
  busy: null,
  error: null,
  retry: null,
  announcement: null,
  wait: null,
};

export type CodeEvent =
  | { type: "edited"; draft: string }
  | { type: "started"; action: CodeAction }
  | { type: "succeeded"; action: CodeAction; code: string | null }
  | { type: "failed"; action: CodeAction; error: CodeError }
  /**
   * The answer was dropped because the session changed meanwhile (`CartOutcome.previousIdentity`): it was the previous
   * identity's cart, so nothing is announced; what was typed stays.
   */
  | { type: "dropped"; action: CodeAction }
  | { type: "waitEnded"; wait: CodeWait | null };

/** The error is the message of the running wait (the 429 with its `Retry-After`). */
function isWaitMessage(state: CodeControlState): boolean {
  return state.wait !== null && state.error !== null && state.error.retryAfterSeconds !== null;
}

export function codeControlReducer(state: CodeControlState, event: CodeEvent): CodeControlState {
  switch (event.type) {
    case "edited":
      // Typing ends an old message, except the wait's: it says why Apply stays disabled.
      return {
        ...state,
        draft: event.draft,
        error: isWaitMessage(state) ? state.error : null,
        retry: null,
      };
    case "started":
      // One action at a time: a second press while one is in flight changes nothing.
      if (state.busy !== null) return state;
      return { ...state, busy: event.action.kind, error: null, retry: null, announcement: null };
    case "succeeded":
      return {
        draft: event.action.kind === "apply" ? "" : state.draft,
        busy: null,
        error: null,
        retry: null,
        announcement:
          event.action.kind === "apply" && event.code !== null
            ? { kind: "applied", code: event.code }
            : { kind: "removed" },
        wait: state.wait,
      };
    case "dropped":
      return { ...state, busy: null, error: null, retry: null, announcement: null };
    case "failed":
      return {
        ...state,
        busy: null,
        error: event.error,
        retry: event.error.retryable ? event.action : null,
        announcement: null,
        wait:
          event.error.retryAfterSeconds === null
            ? state.wait
            : { kind: event.action.kind, seconds: event.error.retryAfterSeconds },
      };
    case "waitEnded":
      // A timer of an older wait (a newer 429 replaced it) ends nothing.
      if (event.wait === null || state.wait !== event.wait) return state;
      return { ...state, wait: null, error: isWaitMessage(state) ? null : state.error };
  }
}

const NETWORK_KEYS: ReadonlySet<string> = new Set(["errors.network", "errors.timeout"]);

/**
 * The message of a failed request. The generic `409 discount_unavailable` (the server never says why), a `400` (the code's
 * format), a `404` (no live cart; the host has already checked that the feature is still on) and a `429` (with its wait) have
 * the feature's own texts; no answer at all says so and offers a retry; anything else keeps its core text, retryable when the
 * server failed (5xx) or the answer was unreadable.
 */
export function codeErrorOf(failure: Failure): CodeError {
  const plain = (messageKey: string, retryable = false): CodeError => ({
    messageKey,
    retryAfterSeconds: null,
    retryable,
  });
  if (failure.status === 409 && failure.code === "discount_unavailable") {
    return plain("features.coupons.error.unavailable");
  }
  if (failure.status === 400) return plain("features.coupons.error.format");
  if (failure.status === 404) return plain("features.coupons.error.noCart");
  if (failure.status === 429) {
    return {
      messageKey: "features.coupons.error.tooMany",
      retryAfterSeconds: failure.retryAfterSeconds,
      retryable: false,
    };
  }
  if (failure.status === null && NETWORK_KEYS.has(failure.messageKey)) {
    return plain("features.coupons.error.network", true);
  }
  const serverFailed = failure.status !== null && failure.status >= 500;
  const unreadable = failure.messageKey === "errors.invalidResponse";
  return plain(failure.messageKey, serverFailed || unreadable);
}

/** The message of an action that threw (a bug, reported to the caller): the control must not stay busy. */
export const UNEXPECTED_ERROR: CodeError = {
  messageKey: "errors.generic",
  retryAfterSeconds: null,
  retryable: false,
};

/** What is wrong with the typed code before any request: blank, or longer than the route takes. */
export function draftProblem(draft: string): CodeError | null {
  if (draft.trim() === "") {
    return {
      messageKey: "features.coupons.error.required",
      retryAfterSeconds: null,
      retryable: false,
    };
  }
  if (draft.length > MAX_CODE_INPUT_LENGTH) {
    return {
      messageKey: "features.coupons.error.format",
      retryAfterSeconds: null,
      retryable: false,
    };
  }
  return null;
}

function hasLines(cart: Cart | null): cart is Cart {
  return cart !== null && cart.lines.length > 0;
}

/**
 * Apply may be pressed with lines in the cart, nothing in flight, no wait of a refused apply running and the page not locked
 * (`locked`: the checkout is being sent). A blank field is answered inline on press, so the button stays reachable and says why.
 */
export function canApply(state: CodeControlState, cart: Cart | null, locked: boolean): boolean {
  return !locked && state.busy === null && state.wait?.kind !== "apply" && hasLines(cart);
}

/** Remove needs an applied code (of any status), nothing in flight, no wait of a refused removal and the page not locked. */
export function canRemove(state: CodeControlState, cart: Cart | null, locked: boolean): boolean {
  return (
    !locked &&
    state.busy === null &&
    state.wait?.kind !== "remove" &&
    cart !== null &&
    cart.discount !== null
  );
}
