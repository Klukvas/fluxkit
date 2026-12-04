import { Inject, Injectable } from "@nestjs/common";
import { ORDER_ACTORS, ORDER_STATUSES, type OrderReadPort } from "@fluxkit/core";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import type { DbExecutor } from "../../common/transaction.js";
import { toAdminPayments } from "../../payments/admin/admin-payment-view.js";
import {
  PaymentsRepository,
  type PaymentEventRow,
  type PaymentRow,
  type RefundRow,
} from "../../payments/attempts/payments.repository.js";
import { toAdminShipments } from "../../shipping/shipments/shipment-view.js";
import type { CodAttentionRow } from "../cod/cod-attention.repository.js";
import { CodAttentionService } from "../cod/cod-attention.service.js";
import { CodRepository, type CodPayoutRow } from "../cod/cod.repository.js";
import {
  adminDiscountsView,
  discountTotalsView,
  isDiscountAllocationUnavailable,
  itemDiscountView,
  snapshotsByOrder,
} from "../order-discount-view.js";
import { optionValuesSchema, viewAddress, parseOrderShipping, textMap } from "../order-view.js";
import {
  OrdersRepository,
  type OrderAdjustmentRow,
  type OrderDiscountRow,
  type OrderItemReservationRow,
  type OrderItemRow,
  type OrderRow,
  type OrderShippingRow,
  type OrderStatusChangeRow,
  type ShipmentRow,
  type ShipmentStatusChangeRow,
} from "../orders.repository.js";
import type { AdminOrderDetail, AdminOrderSummary } from "./admin-orders.schemas.js";

/*
 * The ONE admin view of an order (plan step 6, ADR 0018): `GET /admin/orders/{id}`, the answer of every admin action and
 * the `OrderReadPort` that plugins inject are all this builder, so a rule about what an admin (or a plugin) may see
 * exists once. The plugin view is the admin view minus the staff-only COD members (closure evidence and attention items,
 * ADR 0063 Refinements). It is built field by field from the rows, never by spreading one, so a column added to a table
 * later (a token hash, a fingerprint) can not reach a response by accident. Texts are the full locale maps of the snapshot.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function money(amount: number, currency: string) {
  return { amount, currency };
}

function status(value: string): AdminOrderDetail["status"] {
  if (!ORDER_STATUSES.includes(value as AdminOrderDetail["status"])) {
    throw new RangeError(`The order has an unknown status: ${value}`);
  }
  return value as AdminOrderDetail["status"];
}

function actor(value: string): AdminOrderDetail["history"][number]["actorType"] {
  if (!ORDER_ACTORS.includes(value as AdminOrderDetail["history"][number]["actorType"])) {
    throw new RangeError(`The status journal has an unknown actor: ${value}`);
  }
  return value as AdminOrderDetail["history"][number]["actorType"];
}

function instant(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

/** Everything the view needs, loaded by the caller in a fixed number of statements. */
export interface AdminOrderParts {
  readonly order: OrderRow;
  readonly items: readonly OrderItemRow[];
  readonly history: readonly OrderStatusChangeRow[];
  readonly adjustments: readonly OrderAdjustmentRow[];
  readonly reservations: readonly OrderItemReservationRow[];
  /** The shipping snapshot; `undefined` for an order without one. */
  readonly shipping: OrderShippingRow | undefined;
  /** The discount snapshot; `undefined` for an order without a discount and for a legacy one. */
  readonly discount: OrderDiscountRow | undefined;
  /** The order's shipments, oldest first, and their status journals. */
  readonly shipments: readonly ShipmentRow[];
  readonly shipmentChanges: readonly ShipmentStatusChangeRow[];
  /** The order's payment attempts, oldest first, with the refunds and journal rows of all of them. */
  readonly payments: readonly PaymentRow[];
  readonly paymentRefunds: readonly RefundRow[];
  readonly paymentEvents: readonly PaymentEventRow[];
  /** The COD payout line (settled COD orders only) and the COD attention items, oldest first (ADR 0063). */
  readonly codPayout: CodPayoutRow | undefined;
  readonly codAttention: readonly CodAttentionRow[];
}

/** The order's items with their discount allocations and reservations (`isDiscountUnavailable`: a legacy order). */
function adminItemsView(
  parts: AdminOrderParts,
  isDiscountUnavailable: boolean,
): AdminOrderDetail["items"] {
  const reservationsOf = new Map<string, { status: string; quantity: number }[]>();
  for (const entry of parts.reservations) {
    const list = reservationsOf.get(entry.orderItemId) ?? [];
    list.push({ status: entry.status, quantity: entry.quantity });
    reservationsOf.set(entry.orderItemId, list);
  }
  return parts.items.map((row) => ({
    position: row.position,
    productId: row.productId,
    variantId: row.variantId,
    sku: row.sku,
    productTitle: textMap.parse(row.productTitle),
    variantTitle: row.variantTitle === null ? null : textMap.parse(row.variantTitle),
    optionValues: optionValuesSchema.parse(row.optionValues),
    imageUrl: row.imageUrl,
    unitPrice: money(row.unitAmount, row.currency),
    compareAtAmount: row.compareAtAmount,
    quantity: row.quantity,
    lineTotal: money(row.lineTotal, row.currency),
    ...itemDiscountView(row, isDiscountUnavailable),
    requiresShipping: row.requiresShipping,
    reservations: reservationsOf.get(row.id) ?? [],
  }));
}

/** The totals, the adjustments and the discount members, in the order the response lists them. */
function adminMoneyView(parts: AdminOrderParts) {
  const { order } = parts;
  return {
    subtotal: money(order.subtotalAmount, order.currency),
    shippingTotal: money(order.shippingTotal, order.currency),
    discountTotal: money(order.discountTotal, order.currency),
    taxTotal: money(order.taxTotal, order.currency),
    total: money(order.totalAmount, order.currency),
    adjustments: parts.adjustments.map((row) => ({
      kind: row.kind,
      code: row.code,
      label: textMap.parse(row.label),
      amount: money(row.amount, order.currency),
      includedInPrice: row.includedInPrice,
      source: row.source,
    })),
    discounts: adminDiscountsView(order, parts.discount),
    ...discountTotalsView(order, parts.discount),
  };
}

function adminShippingView(
  parts: AdminOrderParts,
  isDiscountUnavailable: boolean,
): AdminOrderDetail["shipping"] {
  return parts.shipping === undefined
    ? null
    : {
        methodId: parts.shipping.methodId,
        ...parseOrderShipping(parts.shipping, isDiscountUnavailable),
        providerService: parts.shipping.providerService,
        title: textMap.parse(parts.shipping.title),
      };
}

/** The status journal and the lifecycle instants. */
function adminLifecycleView(parts: AdminOrderParts) {
  const { order } = parts;
  return {
    history: parts.history.map((row) => ({
      fromStatus: row.fromStatus === null ? null : status(row.fromStatus),
      toStatus: status(row.toStatus),
      actorType: actor(row.actorType),
      actorAdminId: row.actorAdminId,
      reason: row.reason,
      at: row.createdAt.toISOString(),
    })),
    placedAt: order.placedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    paidAt: instant(order.paidAt),
    fulfilledAt: instant(order.fulfilledAt),
    cancelledAt: instant(order.cancelledAt),
    expiredAt: instant(order.expiredAt),
    cancellationReason: order.cancellationReason,
    paymentReference: order.paymentReference,
  };
}

function closureDisposition(value: string | null): AdminOrderDetail["codClosureDisposition"] {
  if (value !== null && value !== "returned" && value !== "lost") {
    throw new RangeError(`The order has an unknown COD closure disposition: ${value}`);
  }
  return value;
}

/** The members the admin HTTP view has and the plugin view (`OrderReadPort`) leaves out: staff work and free text. */
export type StaffOnlyOrderMember = "codClosureEvidence" | "codAttention";

/** The order view a plugin reads through `OrderReadPort`. */
export type PluginOrderView = Omit<
  AdminOrderDetail,
  StaffOnlyOrderMember | "customerAttachedAt"
> & {
  customerAttachedAt: string | null;
};

/** The cash-on-delivery members a plugin may read too (ADR 0063 §9): admin and plugins, never in a store view. */
function pluginCodView(parts: AdminOrderParts) {
  const { order, codPayout } = parts;
  return {
    codCollection: order.codCollection,
    codShipmentId: order.codShipmentId,
    codClosureDisposition: closureDisposition(order.codClosureDisposition),
    codPayout:
      codPayout === undefined
        ? null
        : {
            payoutReference: codPayout.payoutReference,
            gross: money(codPayout.grossAmount, codPayout.currency),
            net:
              codPayout.netAmount === null ? null : money(codPayout.netAmount, codPayout.currency),
            createdAt: codPayout.createdAt.toISOString(),
          },
  };
}

/** The staff-only COD members: the operator's closure evidence and the attention items (admin HTTP view only). */
function staffCodView(parts: AdminOrderParts) {
  return {
    codClosureEvidence: parts.order.codClosureEvidence,
    codAttention: parts.codAttention.map((row) => ({
      id: row.id,
      code: row.code as AdminOrderDetail["codAttention"][number]["code"],
      shipmentId: row.shipmentId,
      payoutReference: row.payoutReference,
      amount: row.amount === null || row.currency === null ? null : money(row.amount, row.currency),
      createdAt: row.createdAt.toISOString(),
      resolvedAt: instant(row.resolvedAt),
      resolvedBy: row.resolvedBy,
      resolutionNote: row.resolutionNote,
    })),
  };
}

export function buildAdminOrderView(parts: AdminOrderParts): AdminOrderDetail {
  return { ...buildPluginOrderView(parts), ...staffCodView(parts) };
}

export function buildPluginOrderView(parts: AdminOrderParts): PluginOrderView {
  const { order } = parts;
  const isDiscountUnavailable = isDiscountAllocationUnavailable(order, parts.discount);
  return {
    id: order.id,
    number: order.number,
    paymentMethod: order.paymentMethod,
    status: status(order.status),
    locale: order.locale,
    currency: order.currency,
    customerId: order.customerId,
    customerAttachedAt: instant(order.customerAttachedAt),
    isGuest: parts.history.some((row) => row.fromStatus === null && row.actorType === "guest"),
    contact: {
      email: order.email,
      phone: order.phone,
      firstName: order.firstName,
      lastName: order.lastName,
    },
    contactErasedAt: instant(order.contactErasedAt),
    shippingAddress: viewAddress(order, order.shippingAddress),
    billingAddress: viewAddress(order, order.billingAddress),
    items: adminItemsView(parts, isDiscountUnavailable),
    ...adminMoneyView(parts),
    shipping: adminShippingView(parts, isDiscountUnavailable),
    shipments: toAdminShipments(parts.shipments, parts.shipmentChanges),
    payments: toAdminPayments(parts.payments, parts.paymentRefunds, parts.paymentEvents),
    ...adminLifecycleView(parts),
    ...pluginCodView(parts),
  };
}

/** One list row: no addresses, no phone, no names, no journal. */
export function toAdminOrderSummary(
  order: OrderRow,
  itemCount: number,
  discount: OrderDiscountRow | undefined,
): AdminOrderSummary {
  return {
    id: order.id,
    number: order.number,
    paymentMethod: order.paymentMethod,
    codCollection: order.codCollection,
    status: status(order.status),
    placedAt: order.placedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    total: money(order.totalAmount, order.currency),
    currency: order.currency,
    customerId: order.customerId,
    email: order.email,
    itemCount,
    discountTotal: money(order.discountTotal, order.currency),
    discounts: adminDiscountsView(order, discount),
    ...discountTotalsView(order, discount),
  };
}

/**
 * Loads the parts of one order in a fixed number of statements (order, items, journal, adjustments, reservations, shipping,
 * discount snapshot, shipments and their journals, payment attempts with their refunds and journals, the COD payout line
 * and attention items) and builds the view: `getOrder` for the admin routes, `getPluginOrder` for `OrderReadPort`
 * (`PluginOrderReadPort`), the same loading and builder minus the staff-only members.
 */
@Injectable()
export class AdminOrderViewService {
  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(CodRepository) private readonly cod: CodRepository,
    @Inject(CodAttentionService) private readonly codAttention: CodAttentionService,
  ) {}

  /**
   * `undefined` when there is no such order (also for text that is not a uuid). The parts are read in ONE
   * repeatable-read, read-only transaction, so a payment that commits in between can not show a paid order with
   * reservations that are still active.
   */
  async getOrder(orderId: string): Promise<AdminOrderDetail | undefined> {
    const parts = await this.load(orderId);
    return parts === undefined ? undefined : buildAdminOrderView(parts);
  }

  /** The plugin view of `OrderReadPort`: `getOrder` minus the staff-only COD members. */
  async getPluginOrder(orderId: string): Promise<PluginOrderView | undefined> {
    const parts = await this.load(orderId);
    return parts === undefined ? undefined : buildPluginOrderView(parts);
  }

  private async load(orderId: string): Promise<AdminOrderParts | undefined> {
    if (typeof orderId !== "string" || !UUID.test(orderId)) {
      return undefined;
    }
    return this.database.transaction(
      async (snapshot) => {
        const order = await this.orders.findById(snapshot, orderId);
        return order === undefined ? undefined : this.loadParts(snapshot, order);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  private async loadParts(db: DbExecutor, order: OrderRow): Promise<AdminOrderParts> {
    // One after the other: a transaction runs on a single connection.
    const items = await this.orders.listItems(db, [order.id]);
    const history = await this.orders.listHistory(db, [order.id]);
    const adjustments = await this.orders.listAdjustments(db, [order.id]);
    const reservations = await this.orders.listItemReservations(db, [order.id]);
    const [shipping] = await this.orders.listShipping(db, [order.id]);
    const [discount] = await this.orders.listDiscounts(db, [order.id]);
    const shipments = await this.orders.listShipments(db, [order.id]);
    const shipmentChanges = await this.orders.listShipmentStatusChanges(
      db,
      shipments.map((row) => row.id),
    );
    const payments = await this.payments.listAttemptsOfOrder(db, order.id);
    const paymentIds = payments.map((row) => row.id);
    const paymentRefunds = await this.payments.listRefundsOfPayments(db, paymentIds);
    const paymentEvents = await this.payments.listEventsOfPayments(db, paymentIds);
    const codPayout = await this.cod.findPayout(db, order.id);
    const codAttention = await this.codAttention.listOfOrders(db, [order.id]);
    return {
      order,
      items,
      history,
      adjustments,
      reservations,
      shipping,
      discount,
      shipments,
      shipmentChanges,
      payments,
      paymentRefunds,
      paymentEvents,
      codPayout,
      codAttention,
    };
  }

  /** A page of summaries in two statements whatever its size: unit counts and discount snapshots. */
  async summaries(db: DbExecutor, rows: readonly OrderRow[]): Promise<AdminOrderSummary[]> {
    const ids = rows.map((row) => row.id);
    const counts = await this.orders.itemCounts(db, ids);
    const discounts = snapshotsByOrder(await this.orders.listDiscounts(db, ids));
    return rows.map((row) =>
      toAdminOrderSummary(row, counts.get(row.id) ?? 0, discounts.get(row.id)),
    );
  }
}

/**
 * `OrderReadPort` (token `ORDER_READ_PORT`, ADR 0018): what a plugin reads about an order. The admin order view minus the
 * staff-only members (`StaffOnlyOrderMember`), loaded the same way in the same number of statements.
 */
@Injectable()
export class PluginOrderReadPort implements OrderReadPort {
  constructor(@Inject(AdminOrderViewService) private readonly views: AdminOrderViewService) {}

  getOrder(orderId: string): Promise<PluginOrderView | undefined> {
    return this.views.getPluginOrder(orderId);
  }
}
