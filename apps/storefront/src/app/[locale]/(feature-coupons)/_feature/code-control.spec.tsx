import type { Cart } from "@fluxkit/api-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  leftoverText,
  sentinelTranslator,
  textAttributes,
} from "../../../../components/test-helpers";
import { cartLine, cartOf } from "../../../../lib/test-fixtures";
import { CodeControlView, type CodeControlViewProps } from "./code-control";
import {
  codeControlReducer,
  initialCodeControlState,
  type CodeControlState,
} from "./code-control-model";

const t = sentinelTranslator();
const withLines = cartOf([cartLine("v1")]);
const withCode: Cart = {
  ...withLines,
  discount: { source: "coupons", code: "SAVE10", status: "applied" },
};

function view(changes: Partial<CodeControlViewProps> = {}): string {
  return renderToStaticMarkup(
    <CodeControlView
      t={t}
      idBase="cart-code-x"
      state={initialCodeControlState}
      cart={withLines}
      locked={false}
      onDraftChange={() => {}}
      onApply={() => {}}
      onRemove={() => {}}
      onRetry={() => {}}
      {...changes}
    />,
  );
}

const failed = (state: CodeControlState, retryable: boolean): CodeControlState =>
  codeControlReducer(state, {
    type: "failed",
    action: { kind: "remove" },
    error: {
      messageKey: retryable ? "features.coupons.error.network" : "features.coupons.error.tooMany",
      retryAfterSeconds: retryable ? null : 42,
      retryable,
    },
  });

describe("promo code control view", () => {
  it("is a labelled group (never a form) with its field, hint, Apply button and a live region from the start", () => {
    const html = view();
    expect(html).not.toContain("<form");
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-labelledby="cart-code-x-label"');
    expect(html).toContain('<label id="cart-code-x-label" for="cart-code-x-input"');
    expect(html).toContain("§features.coupons.label");
    expect(html).toMatch(
      /<input[^>]*id="cart-code-x-input"[^>]*aria-describedby="cart-code-x-hint"/,
    );
    expect(html).not.toContain("aria-invalid=");
    expect(html).toContain("§features.coupons.apply");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("§features.coupons.remove");
    // Every word comes through the translator.
    expect(leftoverText(html)).toBe("");
    expect(textAttributes(html)).toEqual([]);
  });

  it("shows the applied code with a Remove button named after it", () => {
    const html = view({ cart: withCode });
    expect(html).toContain("§features.coupons.applied");
    expect(html).toContain('data-applied-code="SAVE10"');
    expect(html).toContain('aria-label="§features.coupons.removeLabel"');
  });

  it("disables Apply on an empty cart, while busy and while the page is locked; the busy button says so", () => {
    const empty: Cart = { ...cartOf([]), itemCount: 0, purchasable: false };
    expect(view({ cart: empty })).toMatch(/<button[^>]*disabled=""[^>]*>§features.coupons.apply</);
    expect(view({ locked: true })).toMatch(/<button[^>]*disabled=""[^>]*>§features.coupons.apply</);
    const busy = codeControlReducer(initialCodeControlState, {
      type: "started",
      action: { kind: "apply", code: "SAVE10" },
    });
    expect(view({ state: busy })).toMatch(
      /<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>§features.coupons.applying</,
    );
    expect(view({ state: busy })).toContain('aria-busy="true"');
  });

  it("shows an error inline, linked to the field, announced, with the wait of a 429 and no retry", () => {
    const html = view({ state: failed(initialCodeControlState, false) });
    expect(html).toMatch(
      /<input[^>]*aria-describedby="cart-code-x-hint cart-code-x-error"[^>]*aria-invalid="true"/,
    );
    expect(html).toContain('id="cart-code-x-error"');
    expect(html).toContain("§features.coupons.error.tooMany §errors.retryAfter:42");
    expect(html).not.toContain("§features.coupons.retry");
    expect(html.match(/§features.coupons.error.tooMany/g)).toHaveLength(2);
  });

  it("disables Apply during a 429's Retry-After wait, also after typing, and enables it when the wait ends", () => {
    const limited = codeControlReducer(initialCodeControlState, {
      type: "failed",
      action: { kind: "apply", code: "SAVE10" },
      error: {
        messageKey: "features.coupons.error.tooMany",
        retryAfterSeconds: 42,
        retryable: false,
      },
    });
    const retyped = codeControlReducer(limited, { type: "edited", draft: "SAVE20" });
    expect(view({ state: retyped })).toMatch(
      /<button[^>]*disabled=""[^>]*>§features.coupons.apply</,
    );
    expect(view({ state: retyped })).toContain(
      "§features.coupons.error.tooMany §errors.retryAfter:42",
    );
    const ended = codeControlReducer(retyped, { type: "waitEnded", wait: retyped.wait });
    expect(view({ state: ended })).not.toMatch(
      /<button[^>]*disabled=""[^>]*>§features.coupons.apply</,
    );
  });

  it("offers Try again after a network failure", () => {
    const html = view({ state: failed(initialCodeControlState, true), cart: withCode });
    expect(html).toContain("§features.coupons.error.network");
    expect(html).toContain("§features.coupons.retry");
  });

  it("announces a success in the live region", () => {
    const applied = codeControlReducer(initialCodeControlState, {
      type: "succeeded",
      action: { kind: "apply", code: "save10" },
      code: "SAVE10",
    });
    expect(view({ state: applied, cart: withCode })).toMatch(
      /role="status"[^>]*>§features.coupons.announce.applied</,
    );
  });
});
