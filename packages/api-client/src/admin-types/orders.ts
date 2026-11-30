import type {
  Address,
  Money,
  OrderContact,
  OrderDiscount,
  OrderDiscountTotals,
  OrderPickupPoint,
  OrderStatus,
  ShippingMethodKind,
  ShippingPayer,
} from "../types.js";
import type { LocalizedText, Paginated } from "./common.js";
import type { AdminPayment } from "./payments.js";
import type { AdminShipment } from "./shipments.js";

// ------------------------------------------------------------------- orders

export interface AdminOrderSummary extends OrderDiscountTotals {
  paymentMethod?: string | null;
  id: string;
  number: string;
  status: OrderStatus;
  placedAt: string;
  expiresAt: string;
  total: Money;
  currency: string;
  customerId: string | null;
  /** Null once the contact data of the order was erased (ADR 0033). */
  email: string | null;
  itemCount: number;
  /** Signed (zero or negative), as the order's. */
  discountTotal: Money;
  /** Zero or one entry, as the order's. */
  discounts: AdminOrderDiscount[];
}

/** An order's discount snapshot as the admin sees it: the store shape plus the definition's id and revision. */
export interface AdminOrderDiscount extends OrderDiscount {
  /** The definition's id in its feature; no foreign key, the definition may be gone. */
  sourceId: string;
  revision: number;
}

export type AdminOrderList = Paginated<AdminOrderSummary>;

/** Status and quantity only; the API never answers a reservation id, a location or a stock figure here. */
export interface AdminOrderItemReservation {
  status: string;
  quantity: number;
}

/** A line as it was at purchase time: titles are snapshots in every locale. */
export interface AdminOrderItem {
  position: number;
  productId: string | null;
  variantId: string | null;
  sku: string;
  productTitle: LocalizedText;
  variantTitle: LocalizedText | null;
  optionValues: { option: LocalizedText; value: LocalizedText }[];
  imageUrl: string | null;
  unitPrice: Money;
  compareAtAmount: number | null;
  quantity: number;
  lineTotal: Money;
  /** This line's share of the merchandise discount (positive; zero without one); `null` when unavailable (legacy). */
  discountAmount: Money | null;
  /** `lineTotal` minus `discountAmount`, informational; `null` as `discountAmount`. */
  paidLineTotal: Money | null;
  requiresShipping: boolean;
  reservations: AdminOrderItemReservation[];
}

export interface AdminOrderAdjustment {
  kind: string;
  code: string;
  label: LocalizedText;
  amount: Money;
  includedInPrice: boolean;
  source: string | null;
}

export type OrderActorType = "customer" | "guest" | "admin" | "system";

export interface AdminOrderHistoryEntry {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: OrderActorType;
  actorAdminId: string | null;
  reason: string | null;
  at: string;
}

/** One display rule (discounts plan 11): gross lines + gross shipping + `discountTotal` (signed) = `total`. */
export interface AdminOrder extends OrderDiscountTotals {
  paymentMethod?: string | null;
  id: string;
  number: string;
  status: OrderStatus;
  locale: string;
  currency: string;
  customerId: string | null;
  isGuest: boolean;
  contact: OrderContact;
  /** ISO 8601: when the contact data was anonymised; null for a live contact. */
  contactErasedAt: string | null;
  shippingAddress: Address | null;
  billingAddress: Address | null;
  items: AdminOrderItem[];
  subtotal: Money;
  shippingTotal: Money;
  discountTotal: Money;
  taxTotal: Money;
  total: Money;
  adjustments: AdminOrderAdjustment[];
  /** Zero or one entry: empty without a discount and for an order placed before discount snapshots. */
  discounts: AdminOrderDiscount[];
  /** The shipping snapshot of the checkout; `null` for an order placed without a shipping method. */
  shipping: AdminOrderShipping | null;
  /** The carrier waybills of the order, oldest first (at most one active). */
  shipments: AdminShipment[];
  /** The online payment attempts of the order, oldest first (ADR 0032); empty when none was made. */
  payments: AdminPayment[];
  history: AdminOrderHistoryEntry[];
  placedAt: string;
  expiresAt: string;
  paidAt: string | null;
  fulfilledAt: string | null;
  cancelledAt: string | null;
  expiredAt: string | null;
  cancellationReason: string | null;
  paymentReference: string | null;
}

/** The shipping snapshot of an order as the admin sees it: every locale of the title, the method link. */
export interface AdminOrderShipping {
  /** Null once the method was deleted (the snapshot stays). */
  methodId: string | null;
  methodCode: string;
  kind: ShippingMethodKind;
  providerCode: string | null;
  amount: Money;
  payer: ShippingPayer;
  estimatedCarrierAmount: Money | null;
  destination: OrderPickupPoint | null;
  providerService: string | null;
  title: Record<string, string>;
  /** The discount on the shop's charge (positive, zero without one); `null` when unavailable (legacy). */
  discountAmount: Money | null;
  /** `amount` minus `discountAmount`, informational; `null` as `discountAmount`. */
  shippingPayableTotal: Money | null;
}
