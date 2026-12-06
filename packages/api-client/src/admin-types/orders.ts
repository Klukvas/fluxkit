import type { AdminShippingCodMode } from "./shipping.js";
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
  /** Collection mode snapshotted at checkout, or null for a non-COD order. */
  codCollection: AdminShippingCodMode | null;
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
  /** Null if never attached. Absent on older servers. */
  customerAttachedAt?: string | null;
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
  /** Cash on delivery (ADR 0063): the shipment the order was dispatched on; null before dispatch and for other orders. */
  codShipmentId: string | null;
  codCollection: AdminShippingCodMode | null;
  /** A closed COD order: `returned` or `lost`; null otherwise. */
  codClosureDisposition: AdminCodClosureDisposition | null;
  /** A closed COD order: the carrier's return or loss confirmation; null otherwise and after anonymisation. */
  codClosureEvidence: string | null;
  /** The payout line of a settled COD order; null otherwise. */
  codPayout: AdminCodPayout | null;
  /** COD attention items of the order, open and resolved, oldest first. */
  codAttention: AdminCodAttention[];
}

export type AdminCodClosureDisposition = "returned" | "lost";

export type AdminCodAttentionCode =
  | "partial_payout"
  | "payout_after_closure"
  | "cod_amount_unconfirmed"
  | "waybill_cancelled_after_dispatch"
  | "stale_carrier_answer"
  | "waybill_returned_before_dispatch";

/** The payout line that settled a COD order (ADR 0063 §4). */
export interface AdminCodPayout {
  payoutReference: string;
  /** What the carrier collected: the order total. */
  gross: Money;
  /** What reached the shop after the carrier's fee, when entered. */
  net: Money | null;
  createdAt: string;
}

/** A COD attention item (ADR 0063 §10): work for a person, resolved with a note and kept. */
export interface AdminCodAttention {
  id: string;
  code: AdminCodAttentionCode;
  shipmentId: string | null;
  payoutReference: string | null;
  amount: Money | null;
  createdAt: string;
  resolvedAt: string | null;
  /** Null while open and once that admin user was deleted. */
  resolvedBy: string | null;
  resolutionNote: string | null;
}

/**
 * `GET /admin/cod-attention`: open items, oldest first, plus derived tasks such as overdue work and missing waybills.
 */
export interface AdminCodAttentionList extends Paginated<
  AdminCodAttention & { orderId: string; orderNumber: string }
> {
  pastDispatchDeadline: { orderId: string; orderNumber: string; expiresAt: string }[];
  manualWaybillsNeeded: { orderId: string; orderNumber: string; expiresAt: string }[];
  overdueClaims: {
    orderId: string;
    orderNumber: string;
    shipmentId: string;
    operation: "create" | "cancel";
    claimedAt: string;
  }[];
  blockedProfiles?: { orderId: string; orderNumber: string; reason: "cod_profile_unavailable" }[];
}

/** `POST /admin/orders/{id}/cod-settlement`. */
export interface SettleAdminCodOrderBody {
  /** 1 to 128 letters, digits, punctuation, symbols and spaces (trimmed, NFC); one reference may cover several waybills. */
  payoutReference: string;
  /** Must equal the order total in the order currency. */
  gross: Money;
  /** 0 to the gross, in the gross currency. */
  net?: Money;
}

/** `POST /admin/orders/{id}/cod-closure`. */
export interface CloseAdminCodOrderBody {
  disposition: AdminCodClosureDisposition;
  reason: string;
  /** Required for `lost`, and for `returned` unless the dispatch shipment is `returning` or `returned`. */
  evidenceReference?: string;
}

/** `POST /admin/orders/{id}/cod-attention/{attentionId}/resolve`. */
export interface ResolveAdminCodAttentionBody {
  note: string;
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
