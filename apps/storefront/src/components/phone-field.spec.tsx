import { createTranslator, Field, Input, type InputProps } from "@fluxkit/ui";
import type { ChangeEvent, ComponentProps, ReactElement, SetStateAction } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { pickClientMessages } from "../lib/client-messages";
import { checkPhone, phoneFailure, phoneCountryOptions } from "../lib/phone";
import { messagesByLocale } from "../messages";
import { PhoneField, type PhoneFieldProps } from "./phone-field";
import { findElements, leftoverText, sentinelTranslator, textAttributes } from "./test-helpers";

// Node-only specs need persistent state to exercise the real field callbacks across renders.
const hooks = vi.hoisted(() => ({
  active: false,
  slots: [] as unknown[],
  cursor: 0,
  layouts: [] as (() => void)[],
}));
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
      else hooks.layouts.push(args[0]);
    },
    // The native `beforeinput` listener needs a DOM input; the browser behaviour is covered by e2e `phone-field`.
    useEffect: (...args: Parameters<typeof react.useEffect>) => {
      if (!hooks.active) react.useEffect(...args);
    },
  };
});

function drawField(fieldProps: PhoneFieldProps) {
  hooks.cursor = 0;
  hooks.layouts = [];
  hooks.active = true;
  let tree: ReactElement<ComponentProps<typeof Field>>;
  try {
    tree = PhoneField(fieldProps);
  } finally {
    hooks.active = false;
  }
  const [select] = findElements(Field(tree.props), (element) => element.type === "select");
  const [input] = findElements(Field(tree.props), (element) => element.type === Input);
  expect(input).toBeDefined();
  return {
    html: renderToStaticMarkup(tree),
    input: input?.props as InputProps,
    inputRef: input?.props["ref"] as { current: HTMLInputElement | null },
    select: select?.props as ComponentProps<"select">,
  };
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
  locale: "uk",
  preferredCountries: ["PL", "DE", "US"],
  ...overrides,
});
const render = (overrides: Partial<PhoneFieldProps> = {}) =>
  renderToStaticMarkup(<PhoneField {...props(overrides)} />);
const inputTag = (html: string) => html.match(/<input[^>]*>/)?.[0] ?? "";

describe("PhoneField real Field/Input markup", () => {
  it.each([
    ["JE", "7797712345", 0, 0],
    ["GG", "7781123456", 0, 0],
    ["IM", "7624123456", 0, 0],
    ["AG", "2684641234", 0, 0],
    ["BS", "2423591234", 0, 0],
    ["AG", "4641234", 0, 0],
    ["BS", "3591234", 0, 0],
    ["DE", "015125550100", 5, 1],
    ["GB", "07700900123", 11, 1],
    ["GB", "07400123456", 11, 1],
    ["RU", "8005553535", 0, 0],
    ["RU", "88005553535", 11, 1],
    ["RU", "89161234567", 11, 1],
    ["KZ", "87011234567", 11, 1],
    ["HU", "06201234567", 10, 2],
  ] as const)(
    "keeps %s typed digits and restores the caret at the end after every render",
    (country, number, stripAt, prefixLength) => {
      // The reserved GB 07700 example is plausible but refused by the pinned min metadata.
      expect(checkPhone(number, country).ok).toBe(number !== "07700900123");
      hooks.slots = [];
      let fieldProps = props({
        onValueChange: (value) => {
          fieldProps = { ...fieldProps, value };
        },
      });
      let view = drawField(fieldProps);
      view.select.onChange?.({ currentTarget: { value: country } } as never);
      view = drawField(fieldProps);
      const setSelectionRange = vi.fn();
      view.inputRef.current = { setSelectionRange } as unknown as HTMLInputElement;
      for (let index = 0; index < number.length; index += 1) {
        const previous = String(view.input.value);
        view.input.onSelect?.({
          currentTarget: {
            value: previous,
            selectionStart: previous.length,
            selectionEnd: previous.length,
          },
        } as never);
        const next = previous + number[index];
        view.input.onChange?.({
          currentTarget: { value: next, selectionStart: next.length },
          nativeEvent: { inputType: "insertText" },
        } as never);
        view = drawField(fieldProps);
        for (const effect of hooks.layouts.splice(0)) effect();
        const shown = String(view.input.value);
        expect(view.select.value).toBe(country);
        const entered = number.slice(0, index + 1);
        const digits = shown.replace(/\D/g, "");
        expect(digits).toBe(index + 1 < stripAt ? entered : entered.slice(prefixLength));
        expect(entered.endsWith(digits)).toBe(true);
        expect(setSelectionRange).toHaveBeenLastCalledWith(shown.length, shown.length);
      }
    },
  );

  it.each([
    ["CA", "UA", "4315550100", "CA", "+1 (431) 555-0100"],
    ["DE", "UA", "15125550100", "DE", "+49 15125550100"],
    ["PL", "UA", "380501234567", "UA", "(50) 123-45-67"],
    ["UA", "PL", "48512345678", "PL", "512 345 678"],
  ] as const)(
    "keeps picker and form value consistent for bare %s input with shop default %s",
    (country, shop, next, selected, value) => {
      hooks.slots = [];
      let fieldProps = props({
        country: shop,
        onValueChange: (value) => {
          fieldProps = { ...fieldProps, value };
        },
      });
      let view = drawField(fieldProps);
      view.select.onChange?.({ currentTarget: { value: country } } as never);
      view = drawField(fieldProps);
      view.input.onChange?.({
        currentTarget: { value: next, selectionStart: next.length },
        nativeEvent: { inputType: "insertFromPaste" },
      } as never);
      expect(drawField(fieldProps).select.value).toBe(selected);
      expect(fieldProps.value).toBe(value);
    },
  );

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
    // Neither national interpretation is valid, so the ambiguous 0 stays for validation.
    expect(onValueChange).toHaveBeenCalledWith("+44 050 1234 563");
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

  it.each([
    ["+48512345678", "PL", "512 345 678"],
    ["+380501234567", "UA", "(50) 123-45-67"],
    ["+38050123456789", "UA", "50123456789"],
  ] as const)("server-renders stored %s with its national text", (value, country, text) => {
    hooks.slots = [];
    const view = drawField(props({ value }));
    expect(view.select.value).toBe(country);
    expect(view.input.value).toBe(text);
    expect(view.html).toMatch(new RegExp(`<option value="${country}"[^>]*selected=""`));
  });

  it("keeps a shared calling-code choice through edits and outside values, then reselects across codes", () => {
    hooks.slots = [];
    let fieldProps = props({
      value: "+12025550100",
      onValueChange: (value) => {
        fieldProps = { ...fieldProps, value };
      },
    });
    let view = drawField(fieldProps);
    view.select.onChange?.({ currentTarget: { value: "CA" } } as never);
    view = drawField(fieldProps);
    expect(view.select.value).toBe("CA");
    view.input.onChange?.({
      currentTarget: { value: "(202) 555-0101", selectionStart: 14 },
      nativeEvent: { inputType: "insertText" },
    } as never);
    view = drawField(fieldProps);
    expect(view.select.value).toBe("CA");
    expect(fieldProps.value).toBe("+1 (202) 555-0101");
    fieldProps = { ...fieldProps, value: "+14165550100" };
    expect(drawField(fieldProps).select.value).toBe("CA");
    fieldProps = { ...fieldProps, value: "+4915112345678" };
    expect(drawField(fieldProps).select.value).toBe("DE");
  });

  it("re-masks on picker change and treats it as an edit", () => {
    hooks.slots = [];
    let fieldProps = props({
      value: "(50) 123-45-67",
      failure: phoneFailure("phone", "too_short"),
      onValueChange: (value) => {
        fieldProps = { ...fieldProps, value };
      },
    });
    let view = drawField(fieldProps);
    expect(view.input["aria-invalid"]).toBe(true);
    view.select.onChange?.({ currentTarget: { value: "PL" } } as never);
    view = drawField(fieldProps);
    expect(fieldProps.value).toBe("+48 501 234 567");
    expect(view.input.value).toBe("501 234 567");
    expect(view.input["aria-invalid"]).toBeUndefined();
    view.select.onChange?.({ currentTarget: { value: "UA" } } as never);
    expect(fieldProps.value).toBe("(50) 123-45-67");
  });

  it("puts the input caret at the re-masked end after render without moving select focus", () => {
    hooks.slots = [];
    let fieldProps = props({
      value: "(50) 123-45-67",
      onValueChange: (value) => {
        fieldProps = { ...fieldProps, value };
      },
    });
    let view = drawField(fieldProps);
    const setSelectionRange = vi.fn();
    const focus = vi.fn();
    view.inputRef.current = { setSelectionRange, focus } as unknown as HTMLInputElement;
    view.select.onChange?.({ currentTarget: { value: "PL" } } as never);
    view = drawField(fieldProps);
    for (const effect of hooks.layouts.splice(0)) effect();
    expect(setSelectionRange).toHaveBeenLastCalledWith(11, 11);
    expect(focus).not.toHaveBeenCalled();
    expect(view.input.value).toBe("501 234 567");
  });

  it("keeps a country chosen while empty and preserves foreign composition until compositionend", () => {
    hooks.slots = [];
    let fieldProps = props({
      onValueChange: (value) => {
        fieldProps = { ...fieldProps, value };
      },
    });
    let view = drawField(fieldProps);
    view.select.onChange?.({ currentTarget: { value: "PL" } } as never);
    view = drawField(fieldProps);
    expect(fieldProps.value).toBe("");
    expect(view.select.value).toBe("PL");
    view.input.onCompositionStart?.({} as never);
    view.input.onChange?.({
      currentTarget: { value: "５１２３４５６７８", selectionStart: 9 },
      nativeEvent: { isComposing: true },
    } as never);
    view = drawField(fieldProps);
    expect(view.input.value).toBe("５１２３４５６７８");
    view.input.onCompositionEnd?.({
      currentTarget: { value: "５１２３４５６７８", selectionStart: 9 },
    } as never);
    expect(fieldProps.value).toBe("+48 512 345 678");
  });

  it("keeps every option's hydration suppression local to its ICU-generated text", () => {
    hooks.slots = [];
    const view = drawField(props());
    const options = findElements(view.select.children, (element) => element.type === "option");
    expect(options).toHaveLength(phoneCountryOptions("uk", "UA", ["PL", "DE", "US"]).length);
    expect(options.every((option) => option.props.suppressHydrationWarning === true)).toBe(true);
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

  it("labels the native picker and keeps only hint/error descriptions on the input", () => {
    const html = render();
    expect(html).toContain('id="phone-country"');
    expect(html).toContain('aria-label="§checkout.field.phone.country"');
    expect(html).toContain("🇺🇦 +380</span>");
    expect(inputTag(html)).toContain('aria-describedby="phone-hint"');
    expect(render({ country: "PL" })).toContain("🇵🇱 +48</span>");
    expect(inputTag(render({ country: "PL" }))).not.toContain("placeholder=");
    expect(inputTag(render({ hint: undefined }))).not.toContain("aria-describedby=");
  });

  it("decodes stored foreign numbers and keeps unfinished international entry visible", () => {
    const html = render({ value: "+44 7700 900123" });
    expect(html).toContain('<option value="GB"');
    expect(inputTag(html)).toContain('value="7700900123"');
    expect(inputTag(html)).toContain('aria-describedby="phone-hint"');
    expect(inputTag(render({ value: "+4", hint: undefined }))).toContain('value="+4"');
  });

  it("does not show an error just because the current value is short", () => {
    const html = render({ value: "(5" });
    expect(html).not.toContain("aria-invalid=");
    expect(html).not.toContain('id="phone-error"');
  });

  function selectTag(html: string): string {
    return html.match(/<select[^>]*>/)?.[0] ?? "";
  }

  it("shows form failure with Field error wiring and a dangerous group border", () => {
    const html = render({ value: "(5", failure: phoneFailure("phone", "too_short") });
    expect(inputTag(html)).toContain('aria-invalid="true"');
    expect(inputTag(html)).toContain('aria-describedby="phone-hint phone-error"');
    expect(html).toContain('id="phone-error"');
    expect(html).toContain("§checkout.field.phone.error.too_short");
    expect(selectTag(html)).toContain("border-danger");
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
    // The country select carries the border, so its hit box is as tall as the input; the span around it has none.
    expect(selectTag(html)).toContain("rounded-s-control border-frame border-e-0 bg-transparent");
    expect(html).not.toContain("bg-muted text-muted-foreground border");
    expect(html).not.toContain("!rounded");
  });

  it("has no hardcoded language text (the calling code and mask are data)", () => {
    const html = render();
    // Exclude only the picker subtree: its country names, emoji and calling codes come from Intl/library data.
    expect(leftoverText(html.replace(/<span dir="ltr"[\s\S]*?<\/select><\/span>/g, ""))).toBe("");
    expect(textAttributes(html)).toEqual(["§checkout.field.phone.country", "(__) ___-__-__"]);
  });

  it("has all phone errors in the actual client message subset for both locales", () => {
    for (const locale of ["uk", "en"] as const) {
      const messages = pickClientMessages(messagesByLocale[locale]);
      const t = createTranslator(messages, locale);
      expect(t("checkout.field.phone.country")).toBeTruthy();
      expect(messages["account.field.phone.hint"]).toBeUndefined();
      expect(messages["checkout.field.phone.hint"]).toBeUndefined();
      for (const problem of ["too_short", "too_long", "invalid"] as const)
        expect(() => render({ t, failure: phoneFailure("phone", problem) })).not.toThrow();
    }
  });
});
