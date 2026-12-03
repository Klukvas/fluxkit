import { describe, expect, it } from "vitest";
import { checkoutConfig } from "../config/checkout";
import {
  checkoutFieldOrder,
  checkoutFieldIds,
  initialCheckoutValues,
  SHIPPING_METHOD_FIELD,
  SHIPPING_CITY_FIELD,
  SHIPPING_CITY_NAME_FIELD,
  SHIPPING_POINT_FIELD,
  SHIPPING_POINT_TEXT_FIELD,
} from "./checkout-form";
import { checkoutPaymentContext } from "./checkout-payment";
import {
  checkoutSections,
  checkoutSectionFieldOrder,
  incompleteSectionsThrough,
  initialSection,
  nextSection,
  sectionOfFailure,
  type CheckoutSectionsInput,
} from "./checkout-sections";
import { clientFailure, focusAfterFailure, focusTarget, mergeFieldFailures } from "./failure";
import { initialPaymentMethodsState } from "./payment-methods-store";
import { initialShippingState } from "./shipping-model";
import { cartLine, cartOf, shippingOption, shippingOptionsOf } from "./test-fixtures";

function input(overrides: Partial<CheckoutSectionsInput> = {}): CheckoutSectionsInput {
  const result: CheckoutSectionsInput = {
    cart: cartOf([cartLine("a")]),
    config: checkoutConfig,
    signedIn: false,
    values: {
      ...initialCheckoutValues(checkoutConfig),
      email: "shopper@example.test",
      phone: "(50) 123-45-67",
      firstName: "Olena",
      lastName: "Shevchenko",
      "shippingAddress.city": "Kyiv",
      "shippingAddress.line1": "Street 1",
    },
    shipping: { ...initialShippingState, started: true, answer: shippingOptionsOf([]) },
    paymentMethods: {
      ...initialPaymentMethodsState,
      answer: { methods: [], manualFallback: true, reasons: [] },
    },
    ...overrides,
  };
  if (overrides.paymentMethods === undefined)
    result.paymentMethods = {
      ...result.paymentMethods,
      context: checkoutPaymentContext(result.cart, result.shipping, result.values, result.config),
    };
  return result;
}
const byId = (value: CheckoutSectionsInput, id: string) =>
  checkoutSections(value).find((entry) => entry.id === id);

describe("checkout sections: existing completion rules", () => {
  it("completes contact and an address without shipping methods; payment uses manual fallback", () => {
    const sections = checkoutSections(input());
    expect(sections.map(({ id, status, reachable }) => [id, status, reachable])).toEqual([
      ["contact", "complete", true],
      ["delivery", "complete", true],
      ["payment", "complete", true],
    ]);
    expect(sections[1]?.fields).toContain("shippingAddress.city");
    expect(sections[2]?.summary.key).toBe("checkout.payment.note");
  });
  it("omits Delivery for a digital cart", () => {
    expect(
      checkoutSections(input({ cart: cartOf([cartLine("a")], { requiresShipping: false }) })).map(
        (entry) => entry.id,
      ),
    ).toEqual(["contact", "payment"]);
  });
  it("uses the guest email requirement and the same phone format failure as submit", () => {
    const base = input();
    const values = { ...base.values, email: "", phone: "123" };
    const guest = byId(input({ values }), "contact");
    expect(guest?.status).toBe("incomplete");
    expect(guest?.attention).toBe(true);
    expect(guest?.failure?.fieldErrors.map((error) => error.path)).toEqual(["email", "phone"]);
    expect(
      byId(input({ values: { ...values, phone: "(50) 123-45-67" }, signedIn: true }), "contact")
        ?.complete,
    ).toBe(true);
  });
  it("Continue refuses a partial national mask and accepts the complete number", () => {
    const base = input();
    const partial = checkoutSections(input({ values: { ...base.values, phone: "(50) 12" } }));
    expect(incompleteSectionsThrough(partial, "contact")?.failure?.fieldErrors).toContainEqual({
      path: "phone",
      code: "too_short",
      messageKey: "checkout.field.phone.error.too_short",
    });
    expect(incompleteSectionsThrough(checkoutSections(base), "contact")).toBeNull();
  });

  it("distinguishes blank from attention and locks all sections after incomplete contact", () => {
    const sections = checkoutSections(input({ values: initialCheckoutValues(checkoutConfig) }));
    expect(sections.map((entry) => entry.reachable)).toEqual([true, false, false]);
    expect(sections[0]?.attention).toBe(false);
    expect(sections[1]?.attention).toBe(false); // the preselected country is not shopper input
    expect(
      byId(
        input({ values: { ...initialCheckoutValues(checkoutConfig), firstName: "O" } }),
        "contact",
      )?.attention,
    ).toBe(true);
  });
  it.each(["address", "pickup_point", "store_pickup"] as const)(
    "uses the %s delivery mode's required fields",
    (kind) => {
      const base = input();
      const shipping = {
        ...base.shipping,
        answer: shippingOptionsOf([shippingOption("method", { kind })]),
      };
      const values = { ...base.values, [SHIPPING_METHOD_FIELD]: "method" };
      const incomplete = byId(input({ shipping, values }), "delivery");
      expect(incomplete?.complete).toBe(kind !== "pickup_point");
      const picked = { ...values, [SHIPPING_CITY_FIELD]: "city", [SHIPPING_POINT_FIELD]: "point" };
      expect(byId(input({ shipping, values: picked }), "delivery")?.complete).toBe(true);
      if (kind === "store_pickup") expect(incomplete?.fields).toEqual([SHIPPING_METHOD_FIELD]);
    },
  );
  it("keeps shipping reads loading (including retained answers) and failures incomplete", () => {
    for (const shipping of [initialShippingState, { ...input().shipping, pending: true }]) {
      expect(byId(input({ shipping }), "delivery")?.status).toBe("loading");
      expect(byId(input({ shipping }), "payment")?.reachable).toBe(false);
    }
    const failed = byId(
      input({ shipping: { ...initialShippingState, failure: clientFailure("errors.network") } }),
      "delivery",
    );
    expect(failed?.status).toBe("incomplete");
    expect(failed?.failure?.fieldErrors).toContainEqual(
      expect.objectContaining({ path: SHIPPING_METHOD_FIELD }),
    );
  });
  it("requires an orderable chosen method; an unavailable choice needs attention", () => {
    const base = input();
    const shipping = {
      ...base.shipping,
      answer: shippingOptionsOf([shippingOption("method", { available: false })]),
    };
    const delivery = byId(
      input({ shipping, values: { ...base.values, [SHIPPING_METHOD_FIELD]: "method" } }),
      "delivery",
    );
    expect(delivery?.complete).toBe(false);
    expect(delivery?.attention).toBe(true);
    expect(delivery?.failure?.fieldErrors.map((error) => error.path)).toContain(
      SHIPPING_METHOD_FIELD,
    );
  });
  it("uses paymentMethodsReady, including context identity and stale/lost selection", () => {
    const base = input();
    const state = {
      ...base.paymentMethods,
      answer: {
        methods: [{ code: "fake", kind: "online" as const, labelKey: "payment.method.fake" }],
        manualFallback: false,
        reasons: [],
      },
    };
    expect(byId(input({ paymentMethods: state }), "payment")?.status).toBe("incomplete");
    expect(byId(input({ paymentMethods: state }), "payment")?.attention).toBe(true);
    const selected = { ...state, selected: "fake" };
    expect(byId(input({ paymentMethods: selected }), "payment")?.complete).toBe(true);
    expect(byId(input({ paymentMethods: selected }), "payment")?.summary.key).toBe(
      "payment.method.fake",
    );
    for (const paymentMethods of [
      { ...selected, pending: true },
      { ...selected, context: null },
    ]) {
      expect(byId(input({ paymentMethods }), "payment")?.status).toBe("loading");
    }
    expect(
      byId(
        input({
          paymentMethods: { ...state, answer: null, failure: clientFailure("errors.network") },
        }),
        "payment",
      )?.status,
    ).toBe("incomplete");
    expect(
      byId(input({ paymentMethods: { ...state, answer: null, needsSelection: true } }), "payment")
        ?.attention,
    ).toBe(true);
  });
});

describe("checkout section navigation and summaries", () => {
  it.each(["none", "unchosen", "address", "pickup_point", "store_pickup"] as const)(
    "keeps aggregate address before delivery fields and payment last in %s mode",
    (mode) => {
      const order = checkoutSectionFieldOrder(true, checkoutConfig, mode);
      expect(order.indexOf("shippingAddress")).toBe(order.indexOf("lastName") + 1);
      expect(order.at(-1)).toBe("paymentMethod");
      expect(
        order.filter((path) => path !== "shippingAddress" && path !== "paymentMethod"),
      ).toEqual(checkoutFieldOrder(true, checkoutConfig, mode));
      expect(checkoutSectionFieldOrder(false, checkoutConfig, mode)).toEqual([
        "email",
        "phone",
        "firstName",
        "lastName",
        "paymentMethod",
      ]);
    },
  );
  it("Continue rechecks earlier sections and merges failures through the open section", () => {
    const base = input();
    const values = { ...base.values, firstName: "", "shippingAddress.line1": "" };
    const sections = checkoutSections(input({ values }));
    expect(incompleteSectionsThrough(sections, "delivery")).toEqual({
      open: "contact",
      failure: mergeFieldFailures(sections[0]?.failure ?? null, sections[1]?.failure ?? null),
    });
    const repairedDelivery = checkoutSections(
      input({ values: { ...values, "shippingAddress.line1": "Street 1" } }),
    );
    expect(incompleteSectionsThrough(repairedDelivery, "delivery")).toEqual({
      open: "contact",
      failure: repairedDelivery[0]?.failure,
    });
    expect(
      incompleteSectionsThrough(sections, "contact")?.failure?.fieldErrors.map(
        (error) => error.path,
      ),
    ).toEqual(["firstName"]);
    expect(incompleteSectionsThrough(checkoutSections(base), "delivery")).toBeNull();
  });
  it("a payment-blocked submit reports Contact and Delivery failures while payment reloads", () => {
    const base = input();
    const sections = checkoutSections(
      input({
        values: { ...base.values, firstName: "", "shippingAddress.line1": "" },
        paymentMethods: { ...base.paymentMethods, pending: true },
      }),
    );
    expect(incompleteSectionsThrough(sections, "payment")).toEqual({
      open: "contact",
      failure: mergeFieldFailures(sections[0]?.failure ?? null, sections[1]?.failure ?? null),
    });
    const readyContact = checkoutSections(
      input({
        values: { ...base.values, "shippingAddress.line1": "" },
        paymentMethods: initialPaymentMethodsState,
      }),
    );
    expect(incompleteSectionsThrough(readyContact, "payment")).toEqual({
      open: "delivery",
      failure: readyContact[1]?.failure,
    });
    expect(
      incompleteSectionsThrough(
        checkoutSections(
          input({
            paymentMethods: initialPaymentMethodsState,
          }),
        ),
        "payment",
      ),
    ).toEqual({ open: "payment", failure: null });
  });
  it("shares page order with focus: aggregate shippingAddress precedes paymentMethod", () => {
    const failure = clientFailure(
      "errors.validation_failed",
      ["paymentMethod", "shippingAddress"].map((path) => ({
        path,
        code: "required",
        messageKey: "errors.field.required",
      })),
    );
    const order = checkoutSectionFieldOrder(true, checkoutConfig);
    expect(sectionOfFailure(failure, order)).toBe("delivery");
    expect(focusTarget(failure, order)).toEqual({ kind: "field", path: "shippingAddress" });
    const focused: string[] = [];
    const ids: Record<string, string> = {
      ...checkoutFieldIds(checkoutConfig),
      paymentMethod: "checkout-payment-error",
    };
    expect(
      focusAfterFailure(
        failure,
        order,
        ids,
        { focus: () => focused.push("summary") },
        {
          getElementById: (id) => ({ focus: () => focused.push(id) }),
        },
      ),
    ).toEqual({ kind: "field", path: "shippingAddress" });
    expect(focused).toEqual([ids["shippingAddress"]]);
    // Modes without an address input retain failure.ts's existing summary fallback.
    expect(
      focusAfterFailure(
        failure,
        order,
        {},
        { focus: () => focused.push("summary") },
        {
          getElementById: () => null,
        },
      ),
    ).toEqual({ kind: "summary" });
    expect(focused.at(-1)).toBe("summary");
  });
  it("starts at the first incomplete Contact or Delivery, else Payment without awaiting discovery", () => {
    const base = input();
    expect(
      initialSection(checkoutSections(input({ values: initialCheckoutValues(checkoutConfig) }))),
    ).toBe("contact");
    expect(
      initialSection(
        checkoutSections(input({ values: { ...base.values, "shippingAddress.line1": "" } })),
      ),
    ).toBe("delivery");
    expect(
      initialSection(checkoutSections(input({ paymentMethods: initialPaymentMethodsState }))),
    ).toBe("payment");
    expect(nextSection(checkoutSections(base), "contact")).toBe("payment");
    expect(
      nextSection(
        checkoutSections(input({ values: { ...base.values, "shippingAddress.line1": "" } })),
        "contact",
      ),
    ).toBe("delivery");
  });
  it("builds summary parts from the displayed contact and delivery values", () => {
    const base = input();
    expect(byId(base, "contact")?.summary).toEqual({
      key: "checkout.section.contact.summaryGuest",
      values: {
        email: "shopper@example.test",
        phone: "+380 (50) 123-45-67",
        firstName: "Olena",
        lastName: "Shevchenko",
      },
    });
    expect(byId(input({ signedIn: true }), "contact")?.summary.key).toBe(
      "checkout.section.contact.summary",
    );
    expect(byId(base, "delivery")?.summary).toEqual({
      key: "checkout.section.delivery.summary.none",
      values: { method: "", city: "Kyiv", point: "", line1: "Street 1" },
    });
    const values = {
      ...base.values,
      [SHIPPING_METHOD_FIELD]: "method",
      [SHIPPING_CITY_NAME_FIELD]: "Kyiv, region",
      [SHIPPING_POINT_TEXT_FIELD]: "Branch 298",
    };
    for (const kind of ["address", "pickup_point", "store_pickup"] as const) {
      const shipping = {
        ...base.shipping,
        answer: shippingOptionsOf([shippingOption("method", { kind, title: "Delivery title" })]),
      };
      expect(byId(input({ values, shipping }), "delivery")?.summary).toEqual({
        key: `checkout.section.delivery.summary.${kind}`,
        values: {
          method: "Delivery title",
          city: kind === "pickup_point" ? "Kyiv, region" : "Kyiv",
          point: "Branch 298",
          line1: "Street 1",
        },
      });
    }
  });
  it.each([
    ["email", "contact"],
    ["phone", "contact"],
    ["firstName", "contact"],
    ["lastName", "contact"],
    ["shippingAddress", "delivery"],
    ["shippingAddress.line1", "delivery"],
    ["shipping.cityRef", "delivery"],
    ["shipping.pickupPointRef", "delivery"],
    ["paymentMethod", "payment"],
  ])("maps %s to %s", (path, expected) => {
    const failure = clientFailure("errors.validation_failed", [
      { path, code: "required", messageKey: "errors.field.required" },
    ]);
    expect(sectionOfFailure(failure, checkoutSectionFieldOrder(true, checkoutConfig))).toBe(
      expected,
    );
  });
  it("maps fields in page order, shipping_changed by code, and leaves fieldless failures alone", () => {
    const failure = clientFailure(
      "errors.validation_failed",
      ["paymentMethod", "shippingAddress", "phone"].map((path) => ({
        path,
        code: "required",
        messageKey: "errors.field.required",
      })),
    );
    const order = checkoutSectionFieldOrder(true, checkoutConfig);
    expect(sectionOfFailure(failure, order)).toBe("contact");
    expect(
      sectionOfFailure({ ...failure, fieldErrors: failure.fieldErrors.slice(0, 2) }, order),
    ).toBe("delivery");
    expect(
      sectionOfFailure(
        { ...clientFailure("errors.shipping_changed"), code: "shipping_changed" },
        order,
      ),
    ).toBe("delivery");
    for (const code of [
      "cart_changed",
      "checkout_refused",
      "too_many_open_orders",
      "rate_limited",
      null,
    ]) {
      expect(sectionOfFailure({ ...clientFailure("errors.generic"), code }, order)).toBeNull();
    }
    expect(sectionOfFailure(null, order)).toBeNull();
  });
});
