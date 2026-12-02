import {
  DISCOUNT_CODE_PATTERN,
  PAYMENT_METHOD_CODE_PATTERN,
  CURRENCY_CODES,
  MAX_AMOUNT,
  MAX_LINE_QUANTITY,
  ORDER_NUMBER_PATTERN,
  SHIPMENT_STATUSES,
} from "@fluxkit/core";
import { z } from "zod";

/*
 * The frozen variables of the order and shipment mails (ADR 0031 decision 5, plan 6.3): ids, the order number, small
 * structured data. Money is minor units plus the currency code and is formatted at render time; texts are the ones the
 * order's snapshot holds, resolved for the order's locale when the mail is enqueued and cut to a bounded length.
 * Never a token, a link, a rendered body, a phone or a street address: the guest link is derived at render time.
 */

/** Product and variant titles, the method title and a pickup point description are cut to this many code points. */
export const ORDER_MAIL_TEXT_MAX_CODE_POINTS = 100;

/** Lines printed in the mail; the rest is a count (`moreLines`), so the variables stay far below the 16 KiB cap. */
export const ORDER_MAIL_MAX_LINES = 12;

export const orderNumberSchema = z.string().regex(ORDER_NUMBER_PATTERN);

/** A text kept by `boundedOrderMailText`: at most 100 code points plus an ellipsis (UTF-16 units: twice that). */
const textSchema = z
  .string()
  .min(1)
  .max(ORDER_MAIL_TEXT_MAX_CODE_POINTS * 2 + 2);

export const currencySchema = z.enum(CURRENCY_CODES as [string, ...string[]]);

export const minorUnitsSchema = z.number().int().min(0).max(MAX_AMOUNT);

export const orderLineSchema = z
  .object({
    title: textSchema,
    variantTitle: textSchema.nullable(),
    quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
    lineTotal: minorUnitsSchema,
  })
  .strict();

export const pickupPointSchema = z
  .object({ number: textSchema, city: textSchema, description: textSchema })
  .strict();

export const deliverySchema = z
  .object({
    methodTitle: textSchema.nullable(),
    pickupPoint: pickupPointSchema.nullable(),
    /** The city of the delivery address (an address method); never the street or the recipient. */
    city: textSchema.nullable(),
  })
  .strict();

/**
 * The discount split of an order with a discount snapshot (discounts plan 11): the normalized code and the positive
 * savings on the lines and on the shipping charge, as the order view gives them. Absent for a code-free order and for a
 * legacy order (no snapshot), so their variables stay exactly what they were.
 */
export const discountLinesSchema = z
  .object({
    code: z.string().regex(DISCOUNT_CODE_PATTERN),
    merchandise: minorUnitsSchema,
    shipping: minorUnitsSchema,
  })
  .strict();

export const orderPlacedVariablesSchema = z
  .object({
    paymentMethod: z.string().regex(PAYMENT_METHOD_CODE_PATTERN).nullable().optional(),
    orderNumber: orderNumberSchema,
    currency: currencySchema,
    lines: z.array(orderLineSchema).min(1).max(ORDER_MAIL_MAX_LINES),
    moreLines: z.number().int().min(0),
    subtotal: minorUnitsSchema,
    shipping: minorUnitsSchema,
    discount: minorUnitsSchema,
    /** Optional (additive, discounts PR 2): queued mails without it render as before. */
    discountLines: discountLinesSchema.optional(),
    total: minorUnitsSchema,
    delivery: deliverySchema,
    /**
     * `expires_at` (ISO 8601 UTC) while an online or manual order awaits payment, else `null`. Always `null` for cash on
     * delivery: its `expires_at` is a dispatch deadline, not a payment one (ADR 0063 §5); a COD mail never prints it.
     */
    payBefore: z.iso.datetime().nullable(),
  })
  .strict();

export const orderPaidVariablesSchema = z
  .object({
    orderNumber: orderNumberSchema,
    currency: currencySchema,
    total: minorUnitsSchema,
    paymentMethod: z.string().regex(PAYMENT_METHOD_CODE_PATTERN).nullable().optional(),
  })
  .strict();

export const orderClosedVariablesSchema = z
  .object({
    orderNumber: orderNumberSchema,
    paymentMethod: z.string().regex(PAYMENT_METHOD_CODE_PATTERN).nullable().optional(),
    /**
     * Cash on delivery only (ADR 0063 step 5): whether the order had been dispatched (its stock sold) before it was closed.
     * Optional: mails queued before it, and every non-COD order, have none.
     */
    codDispatched: z.boolean().optional(),
    /**
     * Cash on delivery only, and only `true` (step 5 review): the order was closed undispatched after its waybill came back
     * (`returned`), so the mail says the parcel came back instead of "cancelled before dispatch". Absent otherwise.
     */
    codParcelReturned: z.literal(true).optional(),
  })
  .strict();

/** A tracking number a mail may print (the carrier's waybill number). */
export const ORDER_MAIL_TRACKING_NUMBER_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const trackingNumberSchema = z.string().regex(ORDER_MAIL_TRACKING_NUMBER_PATTERN);

export const shipmentCreatedVariablesSchema = z
  .object({
    orderNumber: orderNumberSchema,
    /** The shipping method's title of the order snapshot (the carrier's name as the shop shows it), or `null`. */
    carrierTitle: textSchema.nullable(),
    trackingNumber: trackingNumberSchema,
    /**
     * Optional (ADR 0063 step 5): the order's method; `cod` turns "on its way" into "label prepared". Enqueued for cash on
     * delivery only (step 5 review), so overrides of the non-COD mail see the variables they always had; mails queued
     * before that may carry another method or `null`, which render as without it.
     */
    paymentMethod: z.string().regex(PAYMENT_METHOD_CODE_PATTERN).nullable().optional(),
  })
  .strict();

/** `order.cod_dispatched` (ADR 0063 step 5): the amount to pay on delivery and the pinned waybill, when it has a number. */
export const orderCodDispatchedVariablesSchema = z
  .object({
    orderNumber: orderNumberSchema,
    currency: currencySchema,
    /** The order total: what the carrier collects on delivery (minor units). */
    total: minorUnitsSchema,
    carrierTitle: textSchema.nullable(),
    trackingNumber: trackingNumberSchema.nullable(),
    /**
     * Optional (step 5 review): the pinned waybill's status when the mail was enqueued; `delivered` turns "on its way, pay
     * when you receive it" into neutral wording. Absent in mails queued before it and when no waybill is pinned.
     */
    shipmentStatus: z.enum(SHIPMENT_STATUSES).optional(),
  })
  .strict();

/** `order.cod_settled` (ADR 0063 step 5): the collected total. */
export const orderCodSettledVariablesSchema = z
  .object({
    orderNumber: orderNumberSchema,
    currency: currencySchema,
    total: minorUnitsSchema,
  })
  .strict();

export type OrderPlacedVariables = z.infer<typeof orderPlacedVariablesSchema>;
export type OrderPaidVariables = z.infer<typeof orderPaidVariablesSchema>;
export type OrderClosedVariables = z.infer<typeof orderClosedVariablesSchema>;
export type ShipmentCreatedVariables = z.infer<typeof shipmentCreatedVariablesSchema>;
export type OrderCodDispatchedVariables = z.infer<typeof orderCodDispatchedVariablesSchema>;
export type OrderCodSettledVariables = z.infer<typeof orderCodSettledVariablesSchema>;

/** `text` cut to `ORDER_MAIL_TEXT_MAX_CODE_POINTS` code points (never inside a surrogate pair), `…` marking the cut. */
export function boundedOrderMailText(text: string): string {
  const points = [...text];
  return points.length <= ORDER_MAIL_TEXT_MAX_CODE_POINTS
    ? text
    : `${points.slice(0, ORDER_MAIL_TEXT_MAX_CODE_POINTS).join("")}…`;
}

/** Sample variables of the placed mail (startup render, admin preview). */
export const ORDER_PLACED_SAMPLE: OrderPlacedVariables = Object.freeze({
  orderNumber: "7K3M-9QX2",
  currency: "UAH",
  lines: Object.freeze([
    Object.freeze({
      title: "Sample product",
      variantTitle: "Sample variant",
      quantity: 2,
      lineTotal: 200_000,
    }),
    Object.freeze({
      title: "Another sample product",
      variantTitle: null,
      quantity: 1,
      lineTotal: 50_000,
    }),
  ]) as OrderPlacedVariables["lines"],
  moreLines: 0,
  subtotal: 250_000,
  shipping: 8_000,
  discount: 10_000,
  discountLines: Object.freeze({ code: "SAMPLE10", merchandise: 10_000, shipping: 0 }),
  total: 248_000,
  delivery: Object.freeze({
    methodTitle: "Sample delivery",
    pickupPoint: Object.freeze({
      number: "12",
      city: "Sample city",
      description: "Sample pickup point, sample street 1",
    }),
    city: null,
  }),
  payBefore: "2030-01-01T12:00:00.000Z",
});
