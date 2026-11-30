import { Inject, Injectable } from "@nestjs/common";
import {
  resolveTextWithFallback,
  SHIPPING_METHOD_KINDS,
  SHIPPING_PAYERS,
  type ShippingMethodKind,
  type ShippingPayer,
  type StoreLocale,
} from "@fluxkit/core";
import { z } from "zod";
import { LOCALE_CONFIG, type LocaleConfig } from "../common/locale.js";
import type { DbExecutor } from "../common/transaction.js";
import { StoreService } from "../catalog/store/store.service.js";
import {
  StorePaymentViews,
  type StoreOrderPaymentView,
} from "../payments/store/store-payment-views.js";
import { toStoreShipments } from "../shipping/shipments/shipment-view.js";
import {
  discountTotalsView,
  isDiscountAllocationUnavailable,
  itemDiscountView,
  shippingDiscountView,
  snapshotsByOrder,
  storeDiscountsView,
} from "./order-discount-view.js";
import {
  OrdersRepository,
  type OrderAdjustmentRow,
  type OrderDiscountRow,
  type OrderItemRow,
  type OrderRow,
  type OrderShippingRow,
  type OrderStatusChangeRow,
  type ShipmentRow,
} from "./orders.repository.js";
import {
  orderPickupPointSchema,
  type StoreOrder,
  type StoreOrderSummary,
} from "./orders.schemas.js";

/*
 * The store view of an order (docs/api/orders.md): what a shopper may see of their own order, resolved to one locale.
 * It is built field by field from the rows, so nothing else can leak into a response: no row ids, no reservation, no
 * admin actor, no token hash, no idempotency key or fingerprint. The snapshot rows hold the full translated texts, so
 * history renders in any locale; a locale the snapshot does not have falls back to the default one and then to any text
 * that exists (an old order must stay readable after the configured locales change).
 */

export const textMap = z.record(z.string(), z.string());
export const optionValuesSchema = z.array(z.object({ option: textMap, value: textMap }));
const address = z.object({
  countryCode: z.string(),
  region: z.string().optional(),
  city: z.string(),
  postalCode: z.string().optional(),
  line1: z.string(),
  line2: z.string().optional(),
  recipientFirstName: z.string().optional(),
  recipientLastName: z.string().optional(),
  recipientPhone: z.string().optional(),
});

function text(map: Readonly<Record<string, string>> | null, locale: StoreLocale): string {
  if (map === null) {
    return "";
  }
  return resolveTextWithFallback(map, locale.locale, locale.defaultLocale) ?? "";
}

export function parseAddress(value: unknown): z.output<typeof address> | null {
  // Stored by the checkout after the core address rules: a stored value that does not parse is damaged data.
  return value === null || value === undefined ? null : address.parse(value);
}

/**
 * An address as the order views show it. An erased order (ADR 0033 decision 5) keeps only `{countryCode}` for accounting;
 * the views show no address for it (the export shows the country), so the address shape of the API stays as it is.
 */
export function viewAddress(
  order: { readonly contactErasedAt: Date | null },
  value: unknown,
): z.output<typeof address> | null {
  return order.contactErasedAt === null ? parseAddress(value) : null;
}

function money(amount: number, currency: string) {
  return { amount, currency };
}

/**
 * The fields of the shipping snapshot both views share (ADR 0029 decision 7); the title is resolved by each view.
 * `isDiscountUnavailable`: a legacy order's waiver is unknown (`order-discount-view.ts`).
 */
export function parseOrderShipping(row: OrderShippingRow, isDiscountUnavailable: boolean) {
  // Written by the checkout under the table's CHECKs: a value that does not parse is damaged data (loud).
  if (!SHIPPING_METHOD_KINDS.includes(row.kind as ShippingMethodKind)) {
    throw new RangeError("The shipping snapshot has an unknown kind");
  }
  if (!SHIPPING_PAYERS.includes(row.payer as ShippingPayer)) {
    throw new RangeError("The shipping snapshot has an unknown payer");
  }
  return {
    methodCode: row.methodCode,
    kind: row.kind as ShippingMethodKind,
    providerCode: row.providerCode,
    amount: money(row.amount, row.currency),
    payer: row.payer as ShippingPayer,
    estimatedCarrierAmount:
      row.estimatedCarrierAmount === null ? null : money(row.estimatedCarrierAmount, row.currency),
    destination: row.destination === null ? null : orderPickupPointSchema.parse(row.destination),
    ...shippingDiscountView(row, isDiscountUnavailable),
  };
}

function toItem(
  row: OrderItemRow,
  locale: StoreLocale,
  isDiscountUnavailable: boolean,
): StoreOrder["items"][number] {
  const options = optionValuesSchema.parse(row.optionValues);
  return {
    sku: row.sku,
    productTitle: text(textMap.parse(row.productTitle), locale),
    variantTitle: row.variantTitle === null ? null : text(textMap.parse(row.variantTitle), locale),
    optionValues: options.map((entry) => ({
      option: text(entry.option, locale),
      value: text(entry.value, locale),
    })),
    imageUrl: row.imageUrl,
    unitPrice: money(row.unitAmount, row.currency),
    compareAtAmount: row.compareAtAmount,
    quantity: row.quantity,
    lineTotal: money(row.lineTotal, row.currency),
    ...itemDiscountView(row, isDiscountUnavailable),
  };
}

/** The totals, the adjustments in the read's locale and the discount members, in the order the response lists them. */
function storeMoneyView(
  order: OrderRow,
  adjustments: readonly OrderAdjustmentRow[],
  discount: OrderDiscountRow | undefined,
  locale: StoreLocale,
) {
  return {
    subtotal: money(order.subtotalAmount, order.currency),
    shippingTotal: money(order.shippingTotal, order.currency),
    discountTotal: money(order.discountTotal, order.currency),
    taxTotal: money(order.taxTotal, order.currency),
    total: money(order.totalAmount, order.currency),
    adjustments: adjustments.map((row) => ({
      kind: row.kind,
      code: row.code,
      label: text(textMap.parse(row.label), locale),
      amount: money(row.amount, order.currency),
      includedInPrice: row.includedInPrice,
    })),
    discounts: storeDiscountsView(order, discount),
    ...discountTotalsView(order, discount),
  };
}

function storePaymentView(payment: StoreOrderPaymentView): StoreOrder["payment"] {
  return {
    ...(payment.unavailableReason === undefined
      ? {}
      : { unavailableReason: payment.unavailableReason }),
    canPay: payment.canPay,
    providers: [...payment.providers],
    latest: payment.latest === null ? null : { ...payment.latest },
  };
}

export function toStoreOrder(
  order: OrderRow,
  items: readonly OrderItemRow[],
  history: readonly OrderStatusChangeRow[],
  adjustments: readonly OrderAdjustmentRow[],
  shipping: OrderShippingRow | undefined,
  discount: OrderDiscountRow | undefined,
  shipments: readonly ShipmentRow[],
  payment: StoreOrderPaymentView,
  locale: StoreLocale,
): StoreOrder {
  const isDiscountUnavailable = isDiscountAllocationUnavailable(order, discount);
  return {
    number: order.number,
    paymentMethod: order.paymentMethod,
    status: order.status as StoreOrder["status"],
    placedAt: order.placedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    currency: order.currency,
    items: items.map((row) => toItem(row, locale, isDiscountUnavailable)),
    ...storeMoneyView(order, adjustments, discount, locale),
    contact: {
      email: order.email,
      phone: order.phone,
      firstName: order.firstName,
      lastName: order.lastName,
    },
    shippingAddress: viewAddress(order, order.shippingAddress),
    billingAddress: viewAddress(order, order.billingAddress),
    shipping:
      shipping === undefined
        ? null
        : {
            ...parseOrderShipping(shipping, isDiscountUnavailable),
            title: text(textMap.parse(shipping.title), locale),
          },
    shipments: toStoreShipments(shipments),
    history: history.map((row) => ({
      status: row.toStatus as StoreOrder["status"],
      at: row.createdAt.toISOString(),
    })),
    payment: storePaymentView(payment),
  };
}

export function toStoreOrderSummary(
  order: OrderRow,
  itemCount: number,
  discount: OrderDiscountRow | undefined,
): StoreOrderSummary {
  return {
    number: order.number,
    paymentMethod: order.paymentMethod,
    status: order.status as StoreOrderSummary["status"],
    placedAt: order.placedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    total: money(order.totalAmount, order.currency),
    itemCount,
    discountTotal: money(order.discountTotal, order.currency),
    discounts: storeDiscountsView(order, discount),
    ...discountTotalsView(order, discount),
  };
}

/** Loads what the store view needs in a fixed number of statements (items, journal, adjustments, shipping, discount snapshot, shipments, payment attempts) and builds it. */
@Injectable()
export class OrderViewService {
  constructor(
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(LOCALE_CONFIG) private readonly config: LocaleConfig,
    @Inject(StorePaymentViews) private readonly payments: StorePaymentViews,
  ) {}

  /**
   * The locale of a read: `?locale` when sent (it must be configured, else `400`), otherwise the locale the order was
   * placed in, or the default one when that locale is no longer configured.
   */
  localeFor(order: OrderRow, requested: string | undefined): StoreLocale {
    if (requested !== undefined) {
      return this.store.resolveLocale(requested);
    }
    return this.store.resolveLocale(
      this.config.locales.includes(order.locale) ? order.locale : undefined,
    );
  }

  async view(db: DbExecutor, order: OrderRow, locale: StoreLocale): Promise<StoreOrder> {
    // One after the other: a transaction runs on a single connection.
    const items = await this.orders.listItems(db, [order.id]);
    const history = await this.orders.listHistory(db, [order.id]);
    const adjustments = await this.orders.listAdjustments(db, [order.id]);
    const [shipping] = await this.orders.listShipping(db, [order.id]);
    const [discount] = await this.orders.listDiscounts(db, [order.id]);
    const shipments = await this.orders.listShipments(db, [order.id]);
    const payment = await this.payments.orderPayment(db, order);
    return toStoreOrder(
      order,
      items,
      history,
      adjustments,
      shipping,
      discount,
      shipments,
      payment,
      locale,
    );
  }

  /** A page of summaries in two statements whatever its size: unit counts and discount snapshots. */
  async summaries(db: DbExecutor, rows: readonly OrderRow[]): Promise<StoreOrderSummary[]> {
    const ids = rows.map((row) => row.id);
    const counts = await this.orders.itemCounts(db, ids);
    const discounts = snapshotsByOrder(await this.orders.listDiscounts(db, ids));
    return rows.map((row) =>
      toStoreOrderSummary(row, counts.get(row.id) ?? 0, discounts.get(row.id)),
    );
  }
}
