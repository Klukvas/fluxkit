import {
  createMoney,
  normalizeDiscountCode,
  parseShippingSelection,
  normalizePhone,
  validateAddress,
  validateEmail,
  validatePersonName,
  type Address,
  type Money,
  type ShippingSelection,
} from "@fluxkit/core";
import { validationFailed, type FieldError } from "../common/problem.js";
import type { CheckoutBody } from "./orders.schemas.js";

export type { CheckoutBody } from "./orders.schemas.js";

/** The checkout request after validation and normalization; everything the rules of core accepted, nothing else. */
export interface CheckoutInput {
  readonly email: string;
  readonly paymentMethod?: string;
  readonly saveAddress?: boolean;
  readonly phone: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly shippingAddress: Address | null;
  readonly billingAddress: Address | null;
  /** As sent; the service checks it against the configured locales. */
  readonly requestedLocale: string | undefined;
  readonly expectedTotal: Money;
  /** The shipping member as core parsed it; `undefined` when it was not sent (or `null`). */
  readonly shipping: ShippingSelection | undefined;
  /** The normalized code the shopper agreed to; absent for a code-free request. */
  readonly discountCode?: string;
  /** The signed (zero or negative) discount total agreed to; present exactly when `discountCode` is. */
  readonly expectedDiscountTotal?: Money;
}

type DiscountConsent = Pick<CheckoutInput, "discountCode" | "expectedDiscountTotal">;

function moneyErrors(
  path: string,
  value: { amount: number; currency: string },
  sign: "nonnegative" | "nonpositive",
): FieldError[] | Money {
  const money = createMoney(value.amount, value.currency);
  if (!money.ok) {
    return [
      {
        path: money.reason === "unsupported_currency" ? `${path}.currency` : `${path}.amount`,
        code: money.reason,
      },
    ];
  }
  if (sign === "nonnegative" && money.money.amount < 0) {
    return [{ path: `${path}.amount`, code: "negative_amount" }];
  }
  if (sign === "nonpositive" && money.money.amount > 0) {
    return [{ path: `${path}.amount`, code: "positive_amount" }];
  }
  return money.money;
}

/**
 * The discount consent (discounts plan 6.3): the normalized code and the signed discount total, both or neither. Nothing
 * is added to a code-free request, so its fingerprint stays version 2.
 */
function parseDiscountConsent(body: Pick<CheckoutBody, "discountCode" | "expectedDiscountTotal">): {
  consent: DiscountConsent;
  errors: FieldError[];
} {
  if (body.discountCode === undefined) {
    return body.expectedDiscountTotal === undefined
      ? { consent: {}, errors: [] }
      : {
          consent: {},
          errors: [{ path: "expectedDiscountTotal", code: "not_allowed_without_discount_code" }],
        };
  }
  const errors: FieldError[] = [];
  const code = normalizeDiscountCode(body.discountCode);
  if (code === null) {
    errors.push({ path: "discountCode", code: "invalid_format" });
  }
  if (body.expectedDiscountTotal === undefined) {
    errors.push({ path: "expectedDiscountTotal", code: "required" });
    return { consent: {}, errors };
  }
  const total = moneyErrors("expectedDiscountTotal", body.expectedDiscountTotal, "nonpositive");
  if (Array.isArray(total)) {
    return { consent: {}, errors: [...errors, ...total] };
  }
  return code === null
    ? { consent: {}, errors }
    : { consent: { discountCode: code, expectedDiscountTotal: total }, errors };
}

function addressErrors(prefix: string, input: unknown): FieldError[] | Address {
  const checked = validateAddress(input);
  if (checked.ok) {
    return checked.address;
  }
  return checked.errors.map(({ field, reason }) => ({
    path: field === "" ? prefix : `${prefix}.${field}`,
    code: reason,
  }));
}

function isErrors(value: FieldError[] | Address): value is FieldError[] {
  return Array.isArray(value);
}

/**
 * The checkout fields judged by the core rules (email, phone, names, addresses, expected total), all errors at once
 * with the path of the field. A signed-in customer may omit the email: the account email is used. Whether a shipping
 * address or a shipping method is needed depends on the cart and the shop's methods and is decided in the checkout
 * transaction; here the `shipping` member is only checked for its shape (core `parseShippingSelection`). The input is not
 * changed.
 */
export function parseCheckoutInput(
  body: CheckoutBody,
  accountEmail: string | undefined,
): CheckoutInput {
  const errors: FieldError[] = [];

  let email = "";
  if (body.email === undefined) {
    if (accountEmail === undefined) {
      errors.push({ path: "email", code: "required" });
    } else {
      email = accountEmail;
    }
  } else {
    const checked = validateEmail(body.email);
    if (checked.ok) {
      email = checked.email;
    } else {
      errors.push({ path: "email", code: checked.reason });
    }
  }

  let phone = "";
  const phoneResult = normalizePhone(body.phone);
  if (phoneResult.ok) {
    phone = phoneResult.phone;
  } else {
    errors.push({ path: "phone", code: phoneResult.reason });
  }

  let firstName = "";
  const firstNameResult = validatePersonName(body.firstName);
  if (firstNameResult.ok) {
    firstName = firstNameResult.name;
  } else {
    errors.push({ path: "firstName", code: firstNameResult.reason });
  }

  let lastName = "";
  const lastNameResult = validatePersonName(body.lastName);
  if (lastNameResult.ok) {
    lastName = lastNameResult.name;
  } else {
    errors.push({ path: "lastName", code: lastNameResult.reason });
  }

  const shippingContext = parseCheckoutShipping(body);
  errors.push(...shippingContext.errors);
  const { shippingAddress, shipping } = shippingContext;
  let billingAddress: Address | null = null;
  if (body.billingAddress !== undefined && body.billingAddress !== null) {
    const checked = addressErrors("billingAddress", body.billingAddress);
    if (isErrors(checked)) {
      errors.push(...checked);
    } else {
      billingAddress = checked;
    }
  }

  let expectedTotal: Money = { amount: 0, currency: "UAH" };
  const total = moneyErrors("expectedTotal", body.expectedTotal, "nonnegative");
  if (Array.isArray(total)) {
    errors.push(...total);
  } else {
    expectedTotal = total;
  }
  const discount = parseDiscountConsent(body);
  errors.push(...discount.errors);

  if (errors.length > 0) {
    throw validationFailed(errors);
  }
  return {
    email,
    ...(body.saveAddress === true ? { saveAddress: true } : {}),
    ...(body.paymentMethod === undefined ? {} : { paymentMethod: body.paymentMethod }),
    phone,
    firstName,
    lastName,
    shippingAddress,
    billingAddress,
    requestedLocale: body.locale,
    expectedTotal,
    shipping,
    ...discount.consent,
  };
}

/** The shared shipping boundary for discovery and placement, with no synthetic contact or money input. */
export function parseCheckoutShipping(body: Pick<CheckoutBody, "shipping" | "shippingAddress">): {
  shippingAddress: Address | null;
  shipping: ShippingSelection | undefined;
  errors: FieldError[];
} {
  const errors: FieldError[] = [];
  let shippingAddress: Address | null = null;
  if (body.shippingAddress !== undefined && body.shippingAddress !== null) {
    const checked = addressErrors("shippingAddress", body.shippingAddress);
    if (isErrors(checked)) {
      errors.push(...checked);
    } else {
      shippingAddress = checked;
    }
  }
  let shipping: ShippingSelection | undefined;
  if (body.shipping !== undefined && body.shipping !== null) {
    const parsed = parseShippingSelection(body.shipping);
    if (parsed.ok) {
      shipping = parsed.selection;
    } else {
      errors.push(
        ...parsed.errors.map(({ field, reason }) => ({
          path: field === "" ? "shipping" : `shipping.${field}`,
          code: reason,
        })),
      );
    }
  }

  return { shippingAddress, shipping, errors };
}
