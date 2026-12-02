import { createTranslator, Field, Input, type InputProps } from "@fluxkit/ui";
import type { ChangeEvent, ComponentProps, ReactElement, SetStateAction } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { pickClientMessages } from "../lib/client-messages";
import { phoneFailure } from "../lib/phone";
import { messagesByLocale } from "../messages";
import { PhoneField, type PhoneFieldProps } from "./phone-field";
import { findElements, leftoverText, sentinelTranslator, textAttributes } from "./test-helpers";

// Node-only specs need persistent state to exercise the real field callbacks across renders.
const hooks = vi.hoisted(() => ({ active: false, slots: [] as unknown[], cursor: 0 }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: <T,>(initial: T) => {
      if (!hooks.active) return react.useState(initial);
      const index = hooks.cursor++;
      if (!(index in hooks.slots)) hooks.slots[index] = initial;
      return [
        hooks.slots[index],
        (next: SetStateAction<T>) => {
          hooks.slots[index] =
            typeof next === "function"
              ? (next as (previous: T) => T)(hooks.slots[index] as T)
              : next;
        },
      ];
    },
    useRef: <T,>(initial: T) => {
      if (!hooks.active) return react.useRef(initial);
      const index = hooks.cursor++;
      if (!(index in hooks.slots)) hooks.slots[index] = { current: initial };
      return hooks.slots[index];
    },
    useLayoutEffect: (...args: Parameters<typeof react.useLayoutEffect>) => {
      if (!hooks.active) react.useLayoutEffect(...args);
    },
    // The native `beforeinput` listener needs a DOM input; the browser behaviour is covered by e2e `phone-field`.
    useEffect: (...args: Parameters<typeof react.useEffect>) => {
      if (!hooks.active) react.useEffect(...args);
    },
  };
});

function drawField(fieldProps: PhoneFieldProps) {
  hooks.cursor = 0;
  hooks.active = true;
  let tree: ReactElement<ComponentProps<typeof Field>>;
  try {
    tree = PhoneField(fieldProps);
  } finally {
    hooks.active = false;
  }
  const [input] = findElements(Field(tree.props), (element) => element.type === Input);
  expect(input).toBeDefined();
  return { html: renderToStaticMarkup(tree), input: input?.props as InputProps };
}

const props = (overrides: Partial<PhoneFieldProps> = {}): PhoneFieldProps => ({
  id: "phone",
  name: "phone",
  label: "§label",
  hint: "§hint",
  failure: null,
  t: sentinelTranslator(),
  value: "",
  onValueChange: vi.fn(),
  country: "UA",
  ...overrides,
});
const render = (overrides: Partial<PhoneFieldProps> = {}) =>
  renderToStaticMarkup(<PhoneField {...props(overrides)} />);
const inputTag = (html: string) => html.match(/<input[^>]*>/)?.[0] ?? "";

describe("PhoneField real Field/Input markup", () => {
  it.each([0, 14])("normalizes mobile wholesale insertText with prior caret %s", (start) => {
    hooks.slots = [];
    const onValueChange = vi.fn();
    const view = drawField(props({ value: "(50) 123-45-67", onValueChange }));
    if (start !== 0)
      view.input.onSelect?.({
        currentTarget: { value: "(50) 123-45-67", selectionStart: start, selectionEnd: start },
      } as never);
    view.input.onChange?.({
      currentTarget: { value: "380671234567", selectionStart: 12 },
      nativeEvent: { inputType: "insertText", data: "380671234567" },
    } as unknown as ChangeEvent<HTMLInputElement>);
    expect(onValueChange).toHaveBeenCalledWith("(67) 123-45-67");
  });

  it("preserves composition text and normalizes it on compositionend", () => {
    hooks.slots = [];
    const onValueChange = vi.fn();
    let fieldProps = props({
      onValueChange: (value) => {
        onValueChange(value);
        fieldProps = { ...fieldProps, value };
      },
    });
    let view = drawField(fieldProps);
    view.input.onCompositionStart?.({ currentTarget: { value: "" } } as never);
    view.input.onChange?.({
      currentTarget: { value: "０５０１２３４５６７", selectionStart: 10 },
      nativeEvent: { inputType: "insertCompositionText", isComposing: true },
    } as unknown as ChangeEvent<HTMLInputElement>);
    expect(onValueChange).toHaveBeenLastCalledWith("０５０１２３４５６７");
    view = drawField(fieldProps);
    expect(view.input.value).toBe("０５０１２３４５６７");
    view.input.onCompositionEnd?.({
      currentTarget: { value: "０５０１２３４５６７", selectionStart: 10 },
    } as never);
    expect(onValueChange).toHaveBeenLastCalledWith("(50) 123-45-67");
  });

  it("keeps composition in the middle anchored to the inserted digit", () => {
    hooks.slots = [];
    const onValueChange = vi.fn();
    const view = drawField(props({ value: "(50) 123-45-67", onValueChange }));
    view.input.onCompositionStart?.({ currentTarget: { value: "(50) 123-45-67" } } as never);
    view.input.onCompositionEnd?.({
      currentTarget: { value: "(50) 1９3-45-67", selectionStart: 7 },
    } as never);
    expect(onValueChange).toHaveBeenCalledWith("(50) 193-45-67");
  });

  it("invalidates a selection recorded before a programmatic value change", () => {
    hooks.slots = [];
    const onValueChange = vi.fn();
    let view = drawField(props({ value: "+44 7700 900123", onValueChange }));
    view.input.onSelect?.({
      currentTarget: { value: "+44 7700 900123", selectionStart: 0, selectionEnd: 14 },
    } as never);
    view = drawField(props({ value: "(38) 012-34-56", onValueChange }));
    view.input.onChange?.({
      currentTarget: { value: "(38) 012-34-5678", selectionStart: 16 },
      nativeEvent: { inputType: "insertFromPaste" },
    } as unknown as ChangeEvent<HTMLInputElement>);
    expect(onValueChange).toHaveBeenCalledWith("(38) 012-34-56");
  });

  it("normalizes plain-event autofill before the field has received focus", () => {
    hooks.slots = [];
    const onValueChange = vi.fn();
    const view = drawField(props({ value: "+44 7700 900123", onValueChange }));
    view.input.onChange?.({
      currentTarget: { value: "0501234563", selectionStart: 10 },
      nativeEvent: {},
    } as unknown as ChangeEvent<HTMLInputElement>);
    expect(onValueChange).toHaveBeenCalledWith("(50) 123-45-63");
  });
  it.each(["onKeyDown", "onSelect", "onPaste", "onCut", "onDrop", "onFocus", "onMouseUp"] as const)(
    "records the selection before replacement from %s",
    (handler) => {
      hooks.slots = [];
      const onValueChange = vi.fn();
      const view = drawField(props({ value: "(50) 123-45-67", onValueChange }));
      expect(view.input.onBeforeInput).toBeUndefined();
      view.input[handler]?.({
        currentTarget: { value: "(50) 123-45-67", selectionStart: 0, selectionEnd: 14 },
      } as never);
      view.input.onChange?.({
        currentTarget: { value: "380671234567", selectionStart: 12 },
        nativeEvent: { inputType: "insertFromPaste" },
      } as unknown as ChangeEvent<HTMLInputElement>);
      expect(onValueChange).toHaveBeenCalledWith("(67) 123-45-67");
    },
  );

  it("hides an edited submit failure through valid blur and shows a new failure object", () => {
    hooks.slots = [];
    let fieldProps = props({
      value: "(5",
      failure: phoneFailure("phone", "too_short"),
      onValueChange: (value) => {
        fieldProps = { ...fieldProps, value };
      },
    });
    let view = drawField(fieldProps);
    expect(view.html).toContain("§checkout.field.phone.error.too_short");
    expect(inputTag(view.html)).toContain('aria-invalid="true"');
    view.input.onPaste?.({
      currentTarget: {
        value: fieldProps.value,
        selectionStart: 0,
        selectionEnd: fieldProps.value.length,
      },
    } as never);
    view.input.onChange?.({
      currentTarget: { value: "0501234567", selectionStart: 10 },
      nativeEvent: { inputType: "insertFromPaste" },
    } as unknown as ChangeEvent<HTMLInputElement>);
    view = drawField(fieldProps);
    expect(view.html).not.toContain('id="phone-error"');
    expect(inputTag(view.html)).not.toContain("aria-invalid=");
    view.input.onBlur?.({} as never);
    view = drawField(fieldProps);
    expect(view.html).not.toContain('id="phone-error"');
    expect(inputTag(view.html)).not.toContain("aria-invalid=");
    fieldProps = { ...fieldProps, failure: phoneFailure("phone", "too_short") };
    view = drawField(fieldProps);
    expect(view.html).toContain("§checkout.field.phone.error.too_short");
    expect(inputTag(view.html)).toContain('aria-invalid="true"');
    view.input.onPaste?.({
      currentTarget: {
        value: fieldProps.value,
        selectionStart: 0,
        selectionEnd: fieldProps.value.length,
      },
    } as never);
    view.input.onChange?.({
      currentTarget: { value: "50", selectionStart: 2 },
      nativeEvent: { inputType: "insertFromPaste" },
    } as unknown as ChangeEvent<HTMLInputElement>);
    view = drawField(fieldProps);
    expect(view.html).not.toContain('id="phone-error"');
    view.input.onBlur?.({} as never);
    view = drawField(fieldProps);
    expect(view.html).toContain("§checkout.field.phone.error.too_short");
    expect(inputTag(view.html)).toContain('aria-invalid="true"');
  });

  it("keeps native label, required, name, tel and direction wiring", () => {
    const html = render();
    const input = inputTag(html);
    expect(html).toContain('<label for="phone"');
    for (const attribute of [
      'id="phone"',
      'name="phone"',
      'type="tel"',
      'inputMode="tel"',
      'autoComplete="tel"',
      'dir="ltr"',
      'required=""',
    ])
      expect(input).toContain(attribute);
    expect(input).toContain('placeholder="(__) ___-__-__"');
    expect(inputTag(render({ required: false }))).not.toContain('required=""');
  });

  it("derives the adornment from the country and describes it before the hint", () => {
    const html = render();
    expect(html).toContain('id="phone-prefix" dir="ltr"');
    expect(html).toContain("+380</span>");
    expect(inputTag(html)).toContain('aria-describedby="phone-prefix phone-hint"');
    expect(render({ country: "PL" })).toContain("+48</span>");
    expect(inputTag(render({ country: "PL" }))).not.toContain("placeholder=");
    expect(inputTag(render({ hint: undefined }))).toContain('aria-describedby="phone-prefix"');
  });

  it("hides the adornment and its description in international mode", () => {
    const html = render({ value: "+44 7700 900123" });
    expect(html).not.toContain('id="phone-prefix"');
    expect(inputTag(html)).toContain('aria-describedby="phone-hint"');
    expect(inputTag(html)).not.toContain("ps-24");
    expect(inputTag(render({ value: "+", hint: undefined }))).not.toContain("aria-describedby");
  });

  it("does not show an error just because the current value is short", () => {
    const html = render({ value: "(5" });
    expect(html).not.toContain("aria-invalid=");
    expect(html).not.toContain('id="phone-error"');
  });

  it("shows form failure with Field error wiring and a dangerous group border", () => {
    const html = render({ value: "(5", failure: phoneFailure("phone", "too_short") });
    expect(inputTag(html)).toContain('aria-invalid="true"');
    expect(inputTag(html)).toContain('aria-describedby="phone-prefix phone-hint phone-error"');
    expect(html).toContain('id="phone-error"');
    expect(html).toContain("§checkout.field.phone.error.too_short");
    expect(html).toContain("bg-muted text-muted-foreground border-danger");
  });

  it("keeps one whole Input border/radius/ring, with logical adornment corners and no conflicting radius class", () => {
    const html = render();
    const classes =
      inputTag(html)
        .match(/class="([^"]*)"/)?.[1]
        ?.split(" ") ?? [];
    expect(classes.filter((name) => name.startsWith("rounded"))).toEqual(["rounded-control"]);
    expect(classes).toContain("border-border-input");
    expect(classes).toContain("aria-invalid:border-danger");
    expect(classes).toContain("focus-visible:outline-ring");
    expect(html).toContain("rounded-s-control border-2 border-e-0");
    expect(html).not.toContain("!rounded");
  });

  it("has no hardcoded language text (the calling code and mask are data)", () => {
    const html = render();
    expect(leftoverText(html.replace(/\+\d+/g, ""))).toBe("");
    expect(textAttributes(html)).toEqual(["(__) ___-__-__"]);
  });

  it("has all phone errors in the actual client message subset for both locales", () => {
    for (const locale of ["uk", "en"] as const) {
      const messages = pickClientMessages(messagesByLocale[locale]);
      const t = createTranslator(messages, locale);
      expect(t("account.field.phone.hint")).toBeTruthy();
      for (const problem of ["too_short", "too_long", "invalid"] as const)
        expect(() => render({ t, failure: phoneFailure("phone", problem) })).not.toThrow();
    }
  });
});
