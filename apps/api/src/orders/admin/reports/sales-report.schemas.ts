import { isSupportedCurrency } from "@fluxkit/core";
import { z } from "zod";
import { timestampSchema } from "../../../common/openapi-formats.js";
import { ORDER_FILTER_MAX_INSTANT, ORDER_FILTER_MIN_INSTANT } from "../admin-orders.schemas.js";

export const intervals = ["day", "month"] as const;

function supportsTimeZone(timeZone: string): boolean {
  // PostgreSQL can interpret bare names like CET as fixed offsets even when Intl applies DST.
  if (timeZone !== "UTC" && !timeZone.includes("/")) return false;
  // Intl can resolve aliases that supportedValuesOf omits, including Europe/Kyiv.
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

const date = z.iso
  .date()
  .refine(
    (value) =>
      Date.parse(value) >= ORDER_FILTER_MIN_INSTANT.getTime() &&
      Date.parse(value) <= ORDER_FILTER_MAX_INSTANT.getTime(),
    "Outside the reporting window",
  );
export const salesQuerySchema = z
  .strictObject({
    from: date,
    to: date,
    interval: z.enum(intervals).default("day"),
    currency: z.string().refine(isSupportedCurrency, "Unsupported currency"),
    timeZone: z
      .string()
      .max(64, { abort: true })
      .regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/, { abort: true })
      .refine(supportsTimeZone, "Unsupported time zone"),
  })
  .refine(
    ({ from, to }) => {
      // ISO dates parse at UTC midnight, so the calendar distance is independent of DST.
      const days = (Date.parse(to) - Date.parse(from)) / 86400000;
      return days > 0 && days <= 366;
    },
    { path: ["to"], message: "Expected a period of 1 to 366 calendar days" },
  );
export type SalesQuery = z.output<typeof salesQuerySchema>;

const calendarDate = z.string().meta({ format: "date" });
const integer = z.string().regex(/^[0-9]+$/);
const metrics = {
  placedOrders: integer,
  paidOrders: integer,
  grossPaidAmount: integer.describe(
    "Stored paid order totals in minor units before refunds, including paid cancellations.",
  ),
};
export const salesReportSchema = z.object({
  asOf: timestampSchema,
  from: calendarDate,
  to: calendarDate,
  interval: z.enum(intervals),
  timeZone: z.string(),
  currency: z.string(),
  totals: z.object({
    ...metrics,
    averageOrderAmount: integer
      .nullable()
      .describe(
        "Overall gross divided by paid orders, rounded half away from zero. Null without paid orders.",
      ),
    cancelledAfterPayment: integer,
    cancelledAfterPaymentAmount: integer,
  }),
  buckets: z.array(z.object({ from: calendarDate, to: calendarDate, ...metrics })).max(366),
  topVariants: z
    .array(
      z.object({
        sku: z.string(),
        productTitle: z.string(),
        variantTitle: z.string().nullable(),
        units: integer,
      }),
    )
    .max(10),
});
export type SalesReport = z.output<typeof salesReportSchema>;
