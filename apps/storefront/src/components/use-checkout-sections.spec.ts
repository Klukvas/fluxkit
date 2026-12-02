import type { FormEvent, SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { checkoutFieldIds, initialCheckoutValues } from "../lib/checkout-form";
import { checkoutSectionFieldOrder, checkoutSections } from "../lib/checkout-sections";
import { checkPhone, phoneFailure, phoneFieldNumber } from "../lib/phone";
import { initialPaymentMethodsState } from "../lib/payment-methods-store";
import { initialShippingState } from "../lib/shipping-model";
import { cartLine, cartOf, shippingOptionsOf } from "../lib/test-fixtures";
import { useForm } from "./use-form";
import { useCheckoutSections } from "./use-checkout-sections";

// Match the existing controller specs: persist hook slots and run changed effects after rendering.
// The form and navigation are real; only React's scheduler and the DOM focus boundary are supplied.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
  dirty: false,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: <T>(initial: T) => {
      const index = hooks.cursor++;
      if (!(index in hooks.slots)) hooks.slots[index] = initial;
      return [
        hooks.slots[index],
        (next: SetStateAction<T>) => {
          const previous = hooks.slots[index] as T;
          const value = typeof next === "function" ? (next as (value: T) => T)(previous) : next;
          if (!Object.is(previous, value)) hooks.dirty = true;
          hooks.slots[index] = value;
        },
      ];
    },
    useRef: <T>(initial: T) => {
      const index = hooks.cursor++;
      if (!(index in hooks.slots)) hooks.slots[index] = { current: initial };
      return hooks.slots[index];
    },
    useEffect: (effect: () => void, deps: readonly unknown[]) => {
      const index = hooks.cursor++;
      const previous = hooks.slots[index] as readonly unknown[] | undefined;
      if (!previous || deps.some((value, i) => !Object.is(value, previous[i])))
        hooks.effects.push(effect);
      hooks.slots[index] = deps;
    },
  };
});

const fieldOrder = checkoutSectionFieldOrder(true, checkoutConfig);
const fieldIds = checkoutFieldIds(checkoutConfig);
const cart = cartOf([cartLine("a")]);
const shipping = { ...initialShippingState, started: true, answer: shippingOptionsOf([]) };
const initial = {
  ...initialCheckoutValues(checkoutConfig),
  email: "shopper@example.test",
  firstName: "Olena",
  lastName: "Shevchenko",
  phone: "(50) 12",
  "shippingAddress.city": "Kyiv",
  "shippingAddress.line1": "",
};
const focused = vi.fn();

function controller(withSections: boolean, order: readonly string[]) {
  const form = useForm({ initial, fieldOrder: order, fieldIds });
  const navigation = withSections
    ? useCheckoutSections({
        ...form,
        fieldOrder: order,
        sections: checkoutSections({
          cart,
          config: checkoutConfig,
          signedIn: false,
          values: form.values,
          shipping,
          paymentMethods: initialPaymentMethodsState,
        }),
        ready: true,
      })
    : null;
  return { form, navigation };
}

function render(withSections = true, order = fieldOrder) {
  for (let count = 0; count < 10; count += 1) {
    hooks.cursor = 0;
    hooks.dirty = false;
    const result = controller(withSections, order);
    hooks.effects.splice(0).forEach((effect) => effect());
    if (!hooks.dirty) return result;
  }
  throw new Error("Controller did not settle");
}

beforeEach(() => {
  hooks.slots = [];
  hooks.effects = [];
  focused.mockClear();
  vi.stubGlobal("document", {
    getElementById: (id: string) => ({
      focus: () => focused(id),
      scrollIntoView: vi.fn(),
    }),
  });
});
afterEach(() => vi.unstubAllGlobals());

const submitOptions = {
  required: ["shippingAddress.line1"] as const,
  leaves: false,
  run: vi.fn(async () => null),
  check: (values: Record<string, string>) => {
    const result = checkPhone(phoneFieldNumber(values["phone"] ?? "", "UA"), "UA");
    return result.ok ? null : phoneFailure("phone", result.problem);
  },
};
const submitEvent = () => ({ preventDefault: vi.fn() }) as unknown as FormEvent<HTMLFormElement>;

describe("checkout field error dismissal", () => {
  it("keeps Contact and focus while dismissing phone beside an address error; a new submit opens Delivery", async () => {
    let view = render();
    await view.form.submit(submitEvent(), submitOptions);
    view = render();
    expect(view.form.failure?.fieldErrors.map(({ path }) => path).sort()).toEqual([
      "phone",
      "shippingAddress.line1",
    ]);
    expect(view.navigation?.open).toBe("contact");
    expect(focused).toHaveBeenLastCalledWith(fieldIds["phone"]);
    focused.mockClear();

    view.form.setValue("phone", "(50) 123");
    view.form.dismissFieldError("phone");
    view = render();
    expect(view.form.failure?.fieldErrors.map(({ path }) => path)).toEqual([
      "shippingAddress.line1",
    ]);
    expect(view.navigation?.open).toBe("contact");
    expect(focused).not.toHaveBeenCalled();
    // Dependency changes must not turn this acknowledgement back into a failed submit.
    view = render(true, [...fieldOrder]);
    expect(view.navigation?.open).toBe("contact");
    expect(focused).not.toHaveBeenCalled();

    view.form.setValue("phone", "(50) 123-45-67");
    view = render();
    await view.form.submit(submitEvent(), submitOptions);
    view = render();
    expect(view.navigation?.open).toBe("delivery");
    expect(focused).toHaveBeenLastCalledWith(fieldIds["shippingAddress.line1"]);
  });

  it("keeps ordinary form dismissal silent and focuses a later failed submit", async () => {
    let view = render(false);
    await view.form.submit(submitEvent(), submitOptions);
    view = render(false);
    expect(focused).toHaveBeenLastCalledWith(fieldIds["phone"]);
    focused.mockClear();
    view.form.dismissFieldError("phone");
    view = render(false);
    expect(focused).not.toHaveBeenCalled();
    await view.form.submit(submitEvent(), submitOptions);
    render(false);
    expect(focused).toHaveBeenLastCalledWith(fieldIds["phone"]);
  });
});
