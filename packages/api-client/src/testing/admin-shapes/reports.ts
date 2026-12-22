import type { AdminSalesReport } from "../../admin-types.js";
import type { Shape } from "../shape.js";
const metrics = {
  placedOrders: "string",
  paidOrders: "string",
  grossPaidAmount: "string",
} as const;
export const salesReport: Shape<AdminSalesReport> = {
  object: {
    asOf: "string",
    from: "string",
    to: "string",
    currency: "string",
    timeZone: "string",
    interval: { enum: ["day", "month"] },
    totals: {
      object: {
        ...metrics,
        averageOrderAmount: { nullable: "string" },
        cancelledAfterPayment: "string",
        cancelledAfterPaymentAmount: "string",
      },
    },
    buckets: { array: { object: { ...metrics, from: "string", to: "string" } } },
    topVariants: {
      array: {
        object: {
          sku: "string",
          productTitle: "string",
          variantTitle: { nullable: "string" },
          units: "string",
        },
      },
    },
  },
};
