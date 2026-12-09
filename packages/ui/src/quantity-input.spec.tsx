import { describe, expect, it } from "vitest";
import {
  QuantityInputView,
  readQuantityDraft,
  settleQuantityDraft,
  type QuantityInputViewProps,
} from "./quantity-input";
import { first, render, tags } from "./test-helpers";

type Handlers = Record<string, (event?: unknown) => void>;

/** The three parts of the stepper as the view returns them: decrease button, number input, increase button. */
function parts(element: ReturnType<typeof QuantityInputView>): {
  decrease: Handlers & Record<string, unknown>;
  input: Handlers & Record<string, unknown>;
  increase: Handlers & Record<string, unknown>;
} {
  const [decrease, input, increase] = (
    element.props as { children: { props: Handlers & Record<string, unknown> }[] }
  ).children;
  if (decrease === undefined || input === undefined || increase === undefined) {
    throw new Error("QuantityInputView did not render three parts");
  }
  return { decrease: decrease.props, input: input.props, increase: increase.props };
}

function harness(overrides: Partial<QuantityInputViewProps> = {}) {
  const changes: number[] = [];
  const drafts: (string | null)[] = [];
  const props: QuantityInputViewProps = {
    value: 1,
    min: 1,
    max: 999,
    label: "Quantity",
    decreaseLabel: "Decrease quantity",
    increaseLabel: "Increase quantity",
    draft: null,
    onChange: (next) => changes.push(next),
    onDraft: (next) => drafts.push(next),
    ...overrides,
  };
  return { changes, drafts, props };
}

function typed(text: string) {
  return { currentTarget: { value: text } };
}

describe("readQuantityDraft", () => {
  it("keeps an empty field as a draft and commits nothing (review Q1: it snapped back to the old number)", () => {
    expect(readQuantityDraft("", 1, 999)).toEqual({ draft: "", commit: null });
  });

  it("commits a whole number inside the bounds and drops the draft", () => {
    expect(readQuantityDraft("3", 1, 999)).toEqual({ draft: null, commit: 3 });
    expect(readQuantityDraft("12", 1, 999)).toEqual({ draft: null, commit: 12 });
  });

  it("clamps a number above max at once, so the field shows the cap", () => {
    expect(readQuantityDraft("5000", 1, 999)).toEqual({ draft: null, commit: 999 });
    expect(readQuantityDraft("7", 1, undefined)).toEqual({ draft: null, commit: 7 });
  });

  it("holds a number below min as a draft: the shopper may still be typing", () => {
    expect(readQuantityDraft("0", 1, 999)).toEqual({ draft: "0", commit: null });
  });

  it("truncates a fraction like the stepper's clamp", () => {
    expect(readQuantityDraft("2.7", 1, 999)).toEqual({ draft: null, commit: 2 });
  });
});

describe("settleQuantityDraft", () => {
  it("returns nothing to commit without a draft or with an empty one (the last valid number stays)", () => {
    expect(settleQuantityDraft(null, 1, 999)).toBeNull();
    expect(settleQuantityDraft("", 1, 999)).toBeNull();
  });

  it("clamps a held number into the bounds", () => {
    expect(settleQuantityDraft("0", 1, 999)).toBe(1);
    expect(settleQuantityDraft("4", 1, 3)).toBe(3);
  });
});

describe("QuantityInputView", () => {
  it("clearing the field and typing 3 gives 3, not 13 (review Q1)", () => {
    const first = harness({ value: 1 });
    parts(QuantityInputView(first.props)).input.onChange?.(typed(""));
    expect(first.changes).toEqual([]);
    expect(first.drafts).toEqual([""]);

    const cleared = harness({ value: 1, draft: "" });
    expect(parts(QuantityInputView(cleared.props)).input.value).toBe("");
    parts(QuantityInputView(cleared.props)).input.onChange?.(typed("3"));
    expect(cleared.changes).toEqual([3]);
    expect(cleared.drafts).toEqual([null]);
  });

  it("an empty field left by blur or Enter goes back to the last valid number without a change", () => {
    const blurred = harness({ value: 4, draft: "" });
    parts(QuantityInputView(blurred.props)).input.onBlur?.();
    expect(blurred.changes).toEqual([]);
    expect(blurred.drafts).toEqual([null]);

    const entered = harness({ value: 4, draft: "" });
    parts(QuantityInputView(entered.props)).input.onKeyDown?.({ key: "Enter" });
    expect(entered.changes).toEqual([]);
    expect(entered.drafts).toEqual([null]);
  });

  it("a held number below min is committed as min on blur", () => {
    const held = harness({ value: 4, draft: "0" });
    parts(QuantityInputView(held.props)).input.onBlur?.();
    expect(held.changes).toEqual([1]);
    expect(held.drafts).toEqual([null]);
  });

  it("selects the number on focus, so typing replaces it", () => {
    let selected = false;
    parts(QuantityInputView(harness().props)).input.onFocus?.({
      currentTarget: { select: () => (selected = true) },
    });
    expect(selected).toBe(true);
  });

  it("shows the draft while one exists, else the value", () => {
    expect(
      first(render(<QuantityInputView {...harness({ value: 2 }).props} />), "input").attributes,
    ).toMatchObject({ value: "2" });
    expect(
      first(render(<QuantityInputView {...harness({ value: 2, draft: "" }).props} />), "input")
        .attributes.value,
    ).toBe("");
  });

  // Review Q8a: a natively disabled button drops the keyboard focus to the page body when the press that reached the
  // bound disables it. The bounds are `aria-disabled` and the click is ignored.
  it("keeps a button at its bound focusable (aria-disabled) and ignores its press", () => {
    const atBounds = harness({ value: 3, min: 3, max: 999, stepMax: 3 });
    const { decrease, increase } = parts(QuantityInputView(atBounds.props));
    expect(decrease.disabled).toBeUndefined();
    expect(increase.disabled).toBeUndefined();
    expect(decrease["aria-disabled"]).toBe(true);
    expect(increase["aria-disabled"]).toBe(true);
    decrease.onClick?.();
    increase.onClick?.();
    expect(atBounds.changes).toEqual([]);

    const markup = render(<QuantityInputView {...atBounds.props} />);
    for (const button of tags(markup, "button")) {
      expect(button.attributes).toMatchObject({ "aria-disabled": "true" });
      expect(button.attributes.disabled).toBeUndefined();
      expect(String(button.attributes.class).split(" ")).toContain("aria-disabled:opacity-50");
    }
  });

  it("steps from the last valid value and drops a draft", () => {
    const stepping = harness({ value: 2, draft: "" });
    parts(QuantityInputView(stepping.props)).increase.onClick?.();
    expect(stepping.changes).toEqual([3]);
    expect(stepping.drafts).toEqual([null]);
  });

  it("a disabled stepper keeps its buttons focusable but inert and disables the field", () => {
    const off = harness({ value: 2, disabled: true });
    const { decrease, input, increase } = parts(QuantityInputView(off.props));
    expect(decrease["aria-disabled"]).toBe(true);
    expect(increase["aria-disabled"]).toBe(true);
    expect(input.disabled).toBe(true);
    decrease.onClick?.();
    increase.onClick?.();
    expect(off.changes).toEqual([]);
  });
});
