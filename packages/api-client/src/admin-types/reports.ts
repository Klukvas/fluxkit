export type AdminSalesInterval = "day" | "month";

/** Exact decimal integers. Gross includes paid cancellations and precedes refunds. */
interface SalesMetrics {
  placedOrders: string;
  paidOrders: string;
  grossPaidAmount: string;
}
export interface AdminSalesReport {
  asOf: string;
  from: string;
  to: string;
  interval: AdminSalesInterval;
  currency: string;
  timeZone: string;
  totals: SalesMetrics & {
    averageOrderAmount: string | null;
    cancelledAfterPayment: string;
    cancelledAfterPaymentAmount: string;
  };
  buckets: (SalesMetrics & { from: string; to: string })[];
  topVariants: { sku: string; productTitle: string; variantTitle: string | null; units: string }[];
}
