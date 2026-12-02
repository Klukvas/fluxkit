import {
  COD_PAYMENT_METHOD,
  isCodPaymentMethod,
  resolveTextWithFallback,
  type AdminOrderTexts,
  type AdminOrderView,
} from "@fluxkit/core";
import {
  boundedOrderMailText,
  ORDER_MAIL_MAX_LINES,
  ORDER_MAIL_TRACKING_NUMBER_PATTERN,
  type OrderClosedVariables,
  type OrderCodDispatchedVariables,
  type OrderCodSettledVariables,
  type OrderPaidVariables,
  type OrderPlacedVariables,
  type ShipmentCreatedVariables,
} from "../templates/index.js";

/*
 * Builds the frozen variables of the order and shipment mails from the order view (`OrderReadPort`). Pure: the view and
 * the locales in, small structured data out (ids, the order number, minor units, bounded texts). Texts are resolved for
 * the order's locale when the mail is enqueued (the snapshot holds every locale; the mail stores one text), so the stored
 * mail renders the same later whatever the catalog does. Nothing here puts a phone, a street, a token or a link into
 * the variables.
 */

/** The text of a translated snapshot field for the order's locale, cut to the mail's bound; `fallback` when it has none. */
function textOf(
  texts: AdminOrderTexts | null,
  locale: string,
  defaultLocale: string,
  fallback: string,
): string {
  return boundedOrderMailText(resolveTextWithFallback(texts, locale, defaultLocale) ?? fallback);
}

/**
 * The discount split of an order with a discount snapshot; nothing for a code-free or a legacy order (split totals
 * `null`), so their variables are exactly the ones before discounts.
 */
function discountLinesOf(view: AdminOrderView): Pick<OrderPlacedVariables, "discountLines"> {
  const snapshot = view.discounts[0];
  const merchandise = view.merchandiseDiscountTotal;
  const shipping = view.shippingDiscountTotal;
  if (snapshot === undefined || merchandise === null || shipping === null) return {};
  return {
    discountLines: {
      code: snapshot.code,
      merchandise: merchandise.amount,
      shipping: shipping.amount,
    },
  };
}

export function orderPlacedVariables(
  view: AdminOrderView,
  defaultLocale: string,
): OrderPlacedVariables {
  const shown = view.items.slice(0, ORDER_MAIL_MAX_LINES);
  const pickup = view.shipping?.destination ?? null;
  const city = pickup === null ? (view.shippingAddress?.city ?? null) : null;
  return {
    ...(view.paymentMethod === undefined ? {} : { paymentMethod: view.paymentMethod }),
    orderNumber: view.number,
    currency: view.currency,
    lines: shown.map((item) => ({
      title: textOf(item.productTitle, view.locale, defaultLocale, item.sku),
      variantTitle:
        item.variantTitle === null
          ? null
          : textOf(item.variantTitle, view.locale, defaultLocale, item.sku),
      quantity: item.quantity,
      lineTotal: item.lineTotal.amount,
    })),
    moreLines: view.items.length - shown.length,
    subtotal: view.subtotal.amount,
    shipping: view.shippingTotal.amount,
    // Discounts are stored as negative adjustments; the mail prints the amount taken off.
    discount: Math.abs(view.discountTotal.amount),
    ...discountLinesOf(view),
    total: view.total.amount,
    delivery: {
      methodTitle:
        view.shipping === null
          ? null
          : textOf(view.shipping.title, view.locale, defaultLocale, view.shipping.methodCode),
      pickupPoint:
        pickup === null
          ? null
          : {
              number: boundedOrderMailText(pickup.number),
              city: boundedOrderMailText(pickup.cityName),
              description: boundedOrderMailText(pickup.description),
            },
      city: city === null || city.trim() === "" ? null : boundedOrderMailText(city),
    },
    // The deadline only while it still applies: a late-delivered event for an order paid or closed since says nothing of it.
    // Never for cash on delivery: its `expiresAt` is a dispatch deadline, not a payment one (ADR 0063 §5).
    payBefore:
      view.status === "awaiting_payment" && !isCodPaymentMethod(view.paymentMethod)
        ? new Date(view.expiresAt).toISOString()
        : null,
  };
}

export function orderPaidVariables(view: AdminOrderView): OrderPaidVariables {
  return {
    orderNumber: view.number,
    currency: view.currency,
    total: view.total.amount,
    ...(view.paymentMethod === undefined ? {} : { paymentMethod: view.paymentMethod }),
  };
}

export function orderClosedVariables(view: AdminOrderView): OrderClosedVariables {
  return {
    orderNumber: view.number,
    ...(view.paymentMethod === undefined ? {} : { paymentMethod: view.paymentMethod }),
    ...(isCodPaymentMethod(view.paymentMethod) ? codClosedVariables(view) : {}),
  };
}

/**
 * A COD order closed after dispatch (refused, returned, lost) keeps `fulfilledAt` (ADR 0063 §2): its stock was sold. One
 * closed undispatched after a COD waybill came back (`returned`) says so (step 5 review).
 */
function codClosedVariables(
  view: AdminOrderView,
): Pick<OrderClosedVariables, "codDispatched" | "codParcelReturned"> {
  const dispatched = view.fulfilledAt !== null;
  const parcelReturned =
    !dispatched &&
    view.shipments.some((entry) => entry.status === "returned" && (entry.cod ?? null) !== null);
  return { codDispatched: dispatched, ...(parcelReturned ? { codParcelReturned: true } : {}) };
}

/** The carrier's name as the shop shows it (the shipping method title of the snapshot), or `null`. */
function carrierTitleOf(view: AdminOrderView, defaultLocale: string): string | null {
  return view.shipping === null
    ? null
    : textOf(view.shipping.title, view.locale, defaultLocale, view.shipping.methodCode);
}

/**
 * `order.cod_dispatched` (ADR 0063 step 5): the total the carrier collects, the tracking number of the waybill the
 * dispatch pinned (`codShipmentId`; `null` when it carries no printable number, the mail still goes) and its status.
 * A settled order (`fulfilled`) reads as `delivered` whatever the waybill says: the payout means the customer paid the
 * carrier on delivery, so "on its way, pay when you receive it" would be wrong (PR3a review).
 */
export function orderCodDispatchedVariables(
  view: AdminOrderView,
  defaultLocale: string,
): OrderCodDispatchedVariables {
  const pinned = view.shipments.find((entry) => entry.id === view.codShipmentId);
  const tracking = pinned?.trackingNumber ?? null;
  return {
    orderNumber: view.number,
    currency: view.currency,
    total: view.total.amount,
    carrierTitle: carrierTitleOf(view, defaultLocale),
    trackingNumber:
      tracking !== null && ORDER_MAIL_TRACKING_NUMBER_PATTERN.test(tracking) ? tracking : null,
    // The state when the mail is enqueued: a late-handled event may find the parcel already delivered (step 5 review).
    ...(view.status === "fulfilled"
      ? { shipmentStatus: "delivered" as const }
      : pinned === undefined
        ? {}
        : { shipmentStatus: pinned.status }),
  };
}

/** `order.cod_settled` (ADR 0063 step 5): the collected total (settlement requires the gross to equal it, §3). */
export function orderCodSettledVariables(view: AdminOrderView): OrderCodSettledVariables {
  return { orderNumber: view.number, currency: view.currency, total: view.total.amount };
}

/** `undefined` when the shipment is not on the order or has no tracking number yet (nothing useful to send). */
export function shipmentCreatedVariables(
  view: AdminOrderView,
  shipmentId: string,
  defaultLocale: string,
): ShipmentCreatedVariables | undefined {
  const shipment = view.shipments.find((entry) => entry.id === shipmentId);
  if (shipment === undefined || shipment.trackingNumber === null) {
    return undefined;
  }
  return {
    orderNumber: view.number,
    carrierTitle: carrierTitleOf(view, defaultLocale),
    trackingNumber: shipment.trackingNumber,
    // Cash on delivery only (step 5 review): fork overrides of the non-COD mail keep the variables they always had.
    ...(isCodPaymentMethod(view.paymentMethod) ? { paymentMethod: COD_PAYMENT_METHOD } : {}),
  };
}
