import type {
  Cart,
  CartDiscountStatus,
  Money,
  Order,
  ShippingOption,
  ShippingOptionDiscountStatus,
} from "@fluxkit/api-client";
import type { Translator } from "@fluxkit/ui";

/**
 * The discount lines of the cart, checkout and order views (discounts plan 11): gross lines and gross shipping, then a
 * separate negative merchandise discount line (labelled with the code), a separate negative shipping discount line, then the
 * payable total. Every amount is a field of the API; this file only CHOOSES which one to show and how to label it. No
 * amount is added, subtracted or negated: a positive saving of the API is shown negative through a message
 * (`order.discount.negative`), a signed amount is formatted as it is.
 */

type MoneyText = (amount: Money) => string;

/** One row of a totals list: the label and the formatted amount. */
export interface DiscountRow {
  /** Stable React key and test hook. */
  id: "merchandise" | "shipping" | "aggregate";
  label: string;
  value: string;
}

function isZero(amount: Money): boolean {
  return amount.amount === 0;
}

/** A positive saving of the API, shown as a reduction. */
function savingText(t: Translator, money: MoneyText, saving: Money): string {
  return t("order.discount.negative", { amount: money(saving) });
}

function codeLabel(t: Translator, code: string | null): string {
  return code === null ? t("order.totals.discount") : t("order.discount.code", { code });
}

/**
 * The discount rows of an order. With a snapshot: the merchandise saving (labelled with the code) and the shipping saving,
 * each only when it is not zero. A legacy order (split totals `null`, `discountTotal` not zero): ONE row with the signed
 * `discountTotal`, labelled with the order's own discount adjustment when it has one, else the generic "Discount". An order
 * without a discount: no row (the view is exactly the code-free one).
 */
export function orderDiscountRows(
  t: Translator,
  order: Pick<
    Order,
    "discountTotal" | "discounts" | "merchandiseDiscountTotal" | "shippingDiscountTotal"
  > & { adjustments: readonly { kind: string; label: string }[] },
  money: MoneyText,
): DiscountRow[] {
  if (isZero(order.discountTotal)) return [];
  const merchandise = order.merchandiseDiscountTotal;
  const shipping = order.shippingDiscountTotal;
  if (merchandise === null || shipping === null) {
    const adjustment = order.adjustments.find((entry) => entry.kind === "discount");
    return [
      {
        id: "aggregate",
        label: adjustment?.label ?? t("order.totals.discount"),
        value: money(order.discountTotal),
      },
    ];
  }
  const code = order.discounts[0]?.code ?? null;
  return [
    ...(isZero(merchandise)
      ? []
      : [
          {
            id: "merchandise" as const,
            label: codeLabel(t, code),
            value: savingText(t, money, merchandise),
          },
        ]),
    ...(isZero(shipping)
      ? []
      : [
          {
            id: "shipping" as const,
            label: t("order.discount.shipping"),
            value: savingText(t, money, shipping),
          },
        ]),
  ];
}

/** A label and a value of an informational detail row (never part of a sum). */
export interface DetailRow {
  label: string;
  value: string;
}

/**
 * The informational detail of an order line: what the line cost after its share of the discount, or "not available" on a
 * legacy order. `null` for a line without a share (and for every line of a code-free order).
 */
export function orderLineDiscountDetail(
  t: Translator,
  item: Pick<Order["items"][number], "discountAmount" | "paidLineTotal">,
  order: Pick<Order, "discountTotal">,
  money: MoneyText,
): DetailRow | null {
  if (item.discountAmount === null || item.paidLineTotal === null) {
    return isZero(order.discountTotal)
      ? null
      : { label: t("order.discount.share"), value: t("order.discount.allocationUnavailable") };
  }
  return isZero(item.discountAmount)
    ? null
    : { label: t("order.discount.linePaid"), value: money(item.paidLineTotal) };
}

/** The informational detail of the order's delivery: what was paid for it after the waiver; `null` without a waiver. */
export function orderShippingDiscountDetail(
  t: Translator,
  shipping: Pick<NonNullable<Order["shipping"]>, "discountAmount" | "shippingPayableTotal">,
  order: Pick<Order, "discountTotal">,
  money: MoneyText,
): DetailRow | null {
  if (shipping.discountAmount === null || shipping.shippingPayableTotal === null) {
    return isZero(order.discountTotal)
      ? null
      : { label: t("order.discount.share"), value: t("order.discount.allocationUnavailable") };
  }
  return isZero(shipping.discountAmount)
    ? null
    : { label: t("order.discount.shippingPaid"), value: money(shipping.shippingPayableTotal) };
}

/** The cart's merchandise discount row (signed `discountTotal`, labelled with the code); `null` without a saving. */
export function cartDiscountRow(
  t: Translator,
  cart: Pick<Cart, "discount" | "discountTotal">,
  money: MoneyText,
): DiscountRow | null {
  if (cart.discount === null || isZero(cart.discountTotal)) return null;
  return {
    id: "merchandise",
    label: codeLabel(t, cart.discount.code),
    value: money(cart.discountTotal),
  };
}

/**
 * The neutral note of a code that saves nothing right now: `pending_shipping`, `no_benefit` and `invalid` of the cart, or
 * the chosen delivery option's `no_benefit` / `invalid` at checkout (the option's status wins: it is the fresher, per
 * method answer). `null` for an applied code, without a code, and for a status the storefront does not know yet.
 */
export function discountStatusNote(
  t: Translator,
  cart: Pick<Cart, "discount">,
  option?: Pick<ShippingOption, "discountStatus"> | null,
): string | null {
  if (cart.discount === null) return null;
  const status: CartDiscountStatus | ShippingOptionDiscountStatus =
    option?.discountStatus ?? cart.discount.status;
  switch (status) {
    case "pending_shipping":
    case "no_benefit":
    case "invalid":
      return t(`cart.discount.status.${status}`, { code: cart.discount.code });
    default:
      return null;
  }
}

/**
 * The checkout's discount rows. Without a code: none (the summary is exactly the code-free one). With delivery in the shop
 * and an orderable option shown: the cart's merchandise row and the option's shipping saving (`discountAmount`), unless
 * the option says the code is `invalid` with it (its `total` is then the gross one, so no saving is shown). Without
 * delivery, or before a method is chosen: the cart's merchandise row.
 */
export function checkoutDiscountRows(
  t: Translator,
  cart: Pick<Cart, "discount" | "discountTotal">,
  shown: Pick<ShippingOption, "discountAmount" | "discountStatus"> | null,
  money: MoneyText,
): DiscountRow[] {
  if (cart.discount === null) return [];
  if (shown?.discountStatus === "invalid") return [];
  const merchandise = cartDiscountRow(t, cart, money);
  const waiver = shown?.discountAmount ?? null;
  return [
    ...(merchandise === null ? [] : [merchandise]),
    ...(waiver === null || isZero(waiver)
      ? []
      : [
          {
            id: "shipping" as const,
            label: t("order.discount.shipping"),
            value: savingText(t, money, waiver),
          },
        ]),
  ];
}

/** What the chosen delivery costs after the code's waiver (`payablePrice`), as detail; `null` without a waiver. */
export function optionShippingDiscountDetail(
  t: Translator,
  option: Pick<ShippingOption, "discountAmount" | "payablePrice">,
  money: MoneyText,
): DetailRow | null {
  const { discountAmount, payablePrice } = option;
  if (discountAmount === null || payablePrice === null || isZero(discountAmount)) return null;
  return { label: t("order.discount.shippingPaid"), value: money(payablePrice) };
}

/**
 * Every discount inside the payable total, signed, as the server gives it: the chosen option's `discountTotal`, else the
 * cart's. `null` without a code or when it is zero.
 */
export function checkoutDiscountTotalNote(
  t: Translator,
  cart: Pick<Cart, "discount" | "discountTotal">,
  shown: Pick<ShippingOption, "discountTotal"> | null,
  money: MoneyText,
): string | null {
  if (cart.discount === null) return null;
  const total = shown === null ? cart.discountTotal : shown.discountTotal;
  if (total === null || isZero(total)) return null;
  return t("checkout.discount.total", { amount: money(total) });
}
