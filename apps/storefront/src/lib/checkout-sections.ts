import type { Cart } from "@fluxkit/api-client";
import type { CheckoutConfig } from "../config/checkout";
import {
  CONTACT_FIELDS,
  COUNTRY_FIELD,
  SHIPPING_CITY_NAME_FIELD,
  SHIPPING_METHOD_FIELD,
  SHIPPING_POINT_TEXT_FIELD,
  checkoutFieldOrder,
  requiredCheckoutFields,
  type CheckoutValues,
} from "./checkout-form";
import { checkoutPaymentContext } from "./checkout-payment";
import { clientFailure, mergeFieldFailures, missingRequired, type Failure } from "./failure";
import { paymentMethodKey } from "./payment-method-name";
import { paymentMethodsReady, type PaymentMethodsState } from "./payment-methods-store";
import { checkPhone, phoneFailure, phoneFieldNumber, phoneFieldDisplay } from "./phone";
import {
  deliveryMode,
  deliveryPlan,
  type DeliveryMode,
  type ShippingState,
} from "./shipping-model";

export type CheckoutSectionId = "contact" | "delivery" | "payment";
export interface CheckoutSectionState {
  id: CheckoutSectionId;
  fields: string[];
  status: "complete" | "loading" | "incomplete";
  complete: boolean;
  reachable: boolean;
  attention: boolean;
  summary: { key: string; values: Record<string, string> };
  failure: Failure | null;
}
export interface CheckoutSectionsInput {
  cart: Cart;
  values: CheckoutValues;
  shipping: ShippingState;
  paymentMethods: PaymentMethodsState;
  signedIn: boolean;
  config: CheckoutConfig;
}

/** Shared by failure navigation and the form's focus effect. */
export function checkoutSectionFieldOrder(
  requiresShipping: boolean,
  config: CheckoutConfig,
  delivery: DeliveryMode = "none",
): string[] {
  const fields = checkoutFieldOrder(requiresShipping, config, delivery);
  return [
    ...fields.filter((path) => sectionOfPath(path) === "contact"),
    ...(requiresShipping ? ["shippingAddress"] : []),
    ...fields.filter((path) => sectionOfPath(path) === "delivery"),
    "paymentMethod",
  ];
}

/** Recheck earlier sections too: an error link can open Delivery while Contact is still incomplete. */
export function incompleteSectionsThrough(
  sections: readonly CheckoutSectionState[],
  through: CheckoutSectionId,
): { open: CheckoutSectionId; failure: Failure | null } | null {
  const incomplete = sections
    .slice(0, sections.findIndex((entry) => entry.id === through) + 1)
    .filter((entry) => !entry.complete);
  const first = incomplete[0];
  return first === undefined
    ? null
    : {
        open: first.id,
        failure: incomplete.reduce<Failure | null>(
          (failure, entry) => mergeFieldFailures(failure, entry.failure),
          null,
        ),
      };
}

export function sectionOfPath(path: string): CheckoutSectionId | null {
  if (CONTACT_FIELDS.some((field) => field === path)) return "contact";
  if (
    path === "shippingAddress" ||
    path.startsWith("shippingAddress.") ||
    path.startsWith("shipping.")
  )
    return "delivery";
  return path === "paymentMethod" ? "payment" : null;
}

/** Navigation uses the same page order as focus, including aggregate address and payment errors. */
export function sectionOfFailure(
  failure: Failure | null,
  order: readonly string[],
): CheckoutSectionId | null {
  if (failure === null) return null;
  const invalid = failure.fieldErrors.map((error) => error.path);
  const first = order.find((path) => invalid.includes(path));
  const section =
    first === undefined
      ? (invalid.map(sectionOfPath).find((candidate) => candidate !== null) ?? null)
      : sectionOfPath(first);
  return section ?? (failure.code === "shipping_changed" ? "delivery" : null);
}

function contactFailure(input: CheckoutSectionsInput, required: string[]): Failure | null {
  const text = input.values["phone"] ?? "";
  const phone = checkPhone(
    phoneFieldNumber(text, input.config.phoneDefaultCountry),
    input.config.phoneDefaultCountry,
  );
  return mergeFieldFailures(
    missingRequired(input.values, required),
    text.trim() === "" || phone.ok ? null : phoneFailure("phone", phone.problem),
  );
}

function deliverySummary(input: CheckoutSectionsInput): CheckoutSectionState["summary"] {
  const { values, cart, shipping } = input;
  const methodCode = values[SHIPPING_METHOD_FIELD] ?? "";
  const mode = deliveryMode(cart, shipping, methodCode);
  const method =
    shipping.answer?.options.find((option) => option.methodCode === methodCode)?.title ?? "";
  return {
    key: `checkout.section.delivery.summary.${mode}`,
    values: {
      method,
      city:
        values[mode === "pickup_point" ? SHIPPING_CITY_NAME_FIELD : "shippingAddress.city"] ?? "",
      point: values[SHIPPING_POINT_TEXT_FIELD] ?? "",
      line1: values["shippingAddress.line1"] ?? "",
    },
  };
}

function sectionFailure(
  input: CheckoutSectionsInput,
  id: CheckoutSectionId,
  required: string[],
): Failure | null {
  if (id === "payment") return null;
  if (id === "contact") return contactFailure(input, required);
  const plan = deliveryPlan(input.cart, input.shipping, input.values[SHIPPING_METHOD_FIELD] ?? "");
  const blocked =
    plan.kind === "blocked"
      ? clientFailure("errors.validation_failed", [
          {
            path: SHIPPING_METHOD_FIELD,
            code: "required",
            messageKey:
              plan.reason === "error"
                ? "checkout.blocked.shippingError"
                : "checkout.blocked.shippingMethod",
          },
        ])
      : null;
  return mergeFieldFailures(missingRequired(input.values, required), blocked);
}

function sectionStatus(
  input: CheckoutSectionsInput,
  id: CheckoutSectionId,
  failure: Failure | null,
): CheckoutSectionState["status"] {
  const { cart, shipping, values, config, paymentMethods } = input;
  if (id === "payment") {
    const context = checkoutPaymentContext(cart, shipping, values, config);
    if (paymentMethodsReady(paymentMethods, context?.key ?? null)) return "complete";
    return paymentMethods.pending ||
      (context !== null &&
        (paymentMethods.context?.key !== context.key ||
          (paymentMethods.answer === null && paymentMethods.failure === null)))
      ? "loading"
      : "incomplete";
  }
  const plan = deliveryPlan(cart, shipping, values[SHIPPING_METHOD_FIELD] ?? "");
  if (
    id === "delivery" &&
    (shipping.pending || (plan.kind === "blocked" && plan.reason === "loading"))
  )
    return "loading";
  return failure === null ? "complete" : "incomplete";
}

function summaryParts(
  input: CheckoutSectionsInput,
  id: CheckoutSectionId,
): CheckoutSectionState["summary"] {
  if (id === "delivery") return deliverySummary(input);
  if (id === "payment")
    return {
      key: input.paymentMethods.answer?.manualFallback
        ? "checkout.payment.note"
        : paymentMethodKey(input.paymentMethods.selected ?? ""),
      values: {},
    };
  return {
    key: input.signedIn
      ? "checkout.section.contact.summary"
      : "checkout.section.contact.summaryGuest",
    values: Object.fromEntries(
      CONTACT_FIELDS.map((path) => [
        path,
        path === "phone"
          ? phoneFieldDisplay(input.values[path] ?? "", input.config.phoneDefaultCountry)
          : (input.values[path] ?? ""),
      ]),
    ),
  };
}

function needsAttention(
  input: CheckoutSectionsInput,
  id: CheckoutSectionId,
  fields: string[],
): boolean {
  const { paymentMethods, values, config } = input;
  return id === "payment"
    ? paymentMethods.answer !== null ||
        paymentMethods.selected !== null ||
        paymentMethods.needsSelection
    : fields.some(
        (path) =>
          (values[path] ?? "").trim() !== "" &&
          (path !== COUNTRY_FIELD || values[path] !== config.defaultCountry),
      );
}

function section(
  input: CheckoutSectionsInput,
  id: CheckoutSectionId,
  fields: string[],
  required: string[],
): CheckoutSectionState {
  const failure = sectionFailure(input, id, required);
  const status = sectionStatus(input, id, failure);
  return {
    id,
    fields,
    status,
    complete: status === "complete",
    reachable: false,
    attention: needsAttention(input, id, fields),
    summary: summaryParts(input, id),
    failure,
  };
}

/** UI state only: the existing form and stores remain the authorities for validation and placement. */
export function checkoutSections(input: CheckoutSectionsInput): CheckoutSectionState[] {
  const { cart, shipping, values, config, signedIn } = input;
  const mode = deliveryMode(cart, shipping, values[SHIPPING_METHOD_FIELD] ?? "");
  const order = [...checkoutFieldOrder(cart.requiresShipping, config, mode), "paymentMethod"];
  const required = requiredCheckoutFields(
    { signedIn, requiresShipping: cart.requiresShipping, delivery: mode },
    config,
  );
  const ids: CheckoutSectionId[] = cart.requiresShipping
    ? ["contact", "delivery", "payment"]
    : ["contact", "payment"];
  const sections = ids.map((id) =>
    section(
      input,
      id,
      order.filter((path) => sectionOfPath(path) === id),
      required.filter((path) => sectionOfPath(path) === id),
    ),
  );
  return sections.map((entry, index) => ({
    ...entry,
    reachable: sections.slice(0, index).every((previous) => previous.complete),
  }));
}

export function initialSection(sections: readonly CheckoutSectionState[]): CheckoutSectionId {
  return sections.find((entry) => entry.id !== "payment" && !entry.complete)?.id ?? "payment";
}

export function nextSection(
  sections: readonly CheckoutSectionState[],
  from: CheckoutSectionId,
): CheckoutSectionId {
  return (
    sections
      .slice(sections.findIndex((entry) => entry.id === from) + 1)
      .find((entry) => !entry.complete)?.id ?? "payment"
  );
}
