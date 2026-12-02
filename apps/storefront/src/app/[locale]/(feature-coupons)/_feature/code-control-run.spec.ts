import type { Cart } from "@fluxkit/api-client";
import { describe, expect, it, vi } from "vitest";
import type { CartOutcome } from "../../../../lib/cart-store";
import type { Failure } from "../../../../lib/failure";
import { cartLine, cartOf } from "../../../../lib/test-fixtures";
import {
  codeControlReducer,
  initialCodeControlState,
  type CodeAction,
  type CodeControlState,
  type CodeEvent,
} from "./code-control-model";
import { runCodeAction } from "./code-control-run";

const notFound: Failure = {
  messageKey: "errors.not_found",
  status: 404,
  code: "not_found",
  retryAfterSeconds: null,
  fieldErrors: [],
};
const withCode: Cart = {
  ...cartOf([cartLine("v1")]),
  discount: { source: "coupons", code: "SAVE10", status: "applied" },
};

/** Runs one action against a scripted write and returns the control's state after it, its events and the focus calls. */
async function run(action: CodeAction, outcome: CartOutcome, featureStillEnabled: boolean) {
  const events: CodeEvent[] = [];
  let state: CodeControlState = initialCodeControlState;
  const focusField = vi.fn();
  const confirmEnabled = vi.fn(() => Promise.resolve(featureStillEnabled));
  await runCodeAction(action, {
    write: () => Promise.resolve(outcome),
    confirmEnabled,
    dispatch: (event) => {
      events.push(event);
      state = codeControlReducer(state, event);
    },
    focusField,
  });
  return { state, events, focusField, confirmEnabled };
}

describe("promo code control: one action through the shared cart store", () => {
  it("a 404 from a feature switched off after the page rendered ends the busy state with a failure (the host removes the control)", async () => {
    const { state, events, focusField, confirmEnabled } = await run(
      { kind: "apply", code: "SAVE10" },
      { status: "failed", failure: notFound },
      false,
    );
    expect(confirmEnabled).toHaveBeenCalledTimes(1);
    expect(events.map((event) => event.type)).toEqual(["started", "failed"]);
    expect(state).toMatchObject({
      busy: null,
      error: { messageKey: "features.coupons.error.noCart" },
    });
    // The control is about to go: the focus is not moved into it.
    expect(focusField).not.toHaveBeenCalled();
  });

  it("a 404 while the feature is still on (no live cart) shows the message and focuses the field", async () => {
    const { state, focusField } = await run(
      { kind: "remove" },
      { status: "failed", failure: notFound },
      true,
    );
    expect(state).toMatchObject({
      busy: null,
      error: { messageKey: "features.coupons.error.noCart" },
    });
    expect(focusField).toHaveBeenCalledTimes(1);
  });

  it("a success announces the code the server applied; a blank field fails before any write", async () => {
    const applied = await run(
      { kind: "apply", code: " save10 " },
      { status: "ok", cart: withCode },
      true,
    );
    expect(applied.state).toMatchObject({
      busy: null,
      announcement: { kind: "applied", code: "SAVE10" },
    });
    expect(applied.confirmEnabled).not.toHaveBeenCalled();
    const blank = await run({ kind: "apply", code: "  " }, { status: "ok", cart: withCode }, true);
    expect(blank.events.map((event) => event.type)).toEqual(["failed"]);
    expect(blank.focusField).toHaveBeenCalledTimes(1);
  });

  it("(N3) a write that throws ends the busy state with a failure, and the error still reaches the caller", async () => {
    const bug = new Error("a bug of the write");
    const events: CodeEvent[] = [];
    let state: CodeControlState = initialCodeControlState;
    const running = runCodeAction(
      { kind: "apply", code: "SAVE10" },
      {
        write: () => Promise.reject(bug),
        confirmEnabled: () => Promise.resolve(true),
        dispatch: (event) => {
          events.push(event);
          state = codeControlReducer(state, event);
        },
        focusField: vi.fn(),
      },
    );
    await expect(running).rejects.toBe(bug);
    expect(events.map((event) => event.type)).toEqual(["started", "failed"]);
    expect(state).toMatchObject({ busy: null, error: { messageKey: "errors.generic" } });
  });

  it("(N3) a confirmation that throws after a 404 leaves the control idle with its message", async () => {
    const bug = new Error("a bug of the confirmation");
    const events: CodeEvent[] = [];
    let state: CodeControlState = initialCodeControlState;
    await expect(
      runCodeAction(
        { kind: "remove" },
        {
          write: () => Promise.resolve({ status: "failed", failure: notFound }),
          confirmEnabled: () => Promise.reject(bug),
          dispatch: (event) => {
            events.push(event);
            state = codeControlReducer(state, event);
          },
          focusField: vi.fn(),
        },
      ),
    ).rejects.toBe(bug);
    // One ending event for the one start: the failure of the answer, not a second one for the bug.
    expect(events.map((event) => event.type)).toEqual(["started", "failed"]);
    expect(state).toMatchObject({
      busy: null,
      error: { messageKey: "features.coupons.error.noCart" },
    });
  });

  it("(N4) an answer dropped because the identity changed announces nothing and keeps what was typed", async () => {
    const { state, events } = await run(
      { kind: "apply", code: "SAVE10" },
      { status: "ok", cart: withCode, previousIdentity: true },
      true,
    );
    expect(events.map((event) => event.type)).toEqual(["started", "dropped"]);
    expect(state).toMatchObject({ busy: null, error: null, announcement: null });
  });
});
