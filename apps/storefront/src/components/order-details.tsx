import type { Address, Order } from "@fluxkit/api-client";
import type { ReactNode } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  textStyles,
  type BadgeVariant,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import { CANCEL_FOCUS_IDS } from "../lib/cancel-focus";
import { isCodOrder } from "../lib/cash-on-delivery";
import { checkoutConfig } from "../config/checkout";
import { formatDateTime } from "../lib/date";
import { failureText } from "../lib/failure";
import { canCancel, orderMoney, orderStatusKey, type ShopMoney } from "../lib/order-model";
import { STATUS_BADGE } from "../lib/order-status-badge";
import type { CancelState } from "../lib/order-store";
import { orderShippingPriceText, pickupKindKey, shipmentStatusKey } from "../lib/shipping-text";
import { paymentMethodKey } from "../lib/payment-method-name";
import { storedPhoneDisplay } from "../lib/phone";
import {
  orderDiscountRows,
  orderLineDiscountDetail,
  orderShippingDiscountDetail,
  type DetailRow,
} from "../lib/discount-lines";
import type { MoneyText } from "../lib/money";
import { CheckoutSteps } from "./checkout-steps";
import { CodOrderPaymentView } from "./cod-order-payment";

/**
 * One order as the guest order page and the customer's order page show it: status (text and badge, never colour alone),
 * the payment wording while it awaits payment (owner answer 9: neutral message keys a shop replaces, the expiry time, no
 * claim that paying online is possible; a cash-on-delivery order has its delivery-payment block instead), items, totals,
 * contact, address, history, and the cancel with a confirmation step. Pure: props in, markup out. Every amount is the API's,
 * only formatted.
 */

/** The status of a carrier waybill is always text; the badge colour is only a hint. */
const SHIPMENT_BADGE: Record<string, BadgeVariant> = {
  delivered: "success",
  arrived: "success",
  returning: "warning",
  returned: "warning",
  cancelled: "neutral",
  failed: "danger",
};

function countryName(code: string, locale: string): string {
  return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
}

/** The address lines in a neutral order; a shop that needs another postal format changes this function only. */
export function addressLines(address: Address, locale: string): string[] {
  const recipient = [address.recipientFirstName, address.recipientLastName]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
  const place = [address.postalCode, address.city].filter((part) => part !== undefined).join(" ");
  return [
    recipient,
    address.line1,
    address.line2 ?? "",
    place,
    address.region ?? "",
    countryName(address.countryCode, locale),
    address.recipientPhone ?? "",
  ].filter((line) => line !== "");
}

export interface OrderDetailsViewProps {
  order: Order;
  t: Translator;
  locale: Locale;
  shop: ShopMoney;
  cancel: CancelState;
  onAskCancel: () => void;
  onKeepOrder: () => void;
  onConfirmCancel: () => void;
  /**
   * The online payment section (`PaymentSectionView`), given by the page when the shop takes payments online and this order
   * has something to show. It replaces the neutral "the shop will contact you" wording, which would be wrong beside a pay button.
   */
  payment?: ReactNode;
  /** Shown right under the heading and the status (the guest page's "Save this link" callout): the confirmation comes first. */
  afterHeading?: ReactNode;
}

/**
 * The heading's text with the order number kept on one line (review D-10: "GCAD-" and "8X10" must not part at the hyphen).
 * The translated sentence is split around the number, so any locale's word order works; the text stays a plain hyphen.
 */
export function headingParts(text: string, number: string): [string, string, string] {
  const at = text.indexOf(number);
  if (at === -1) return [text, "", ""];
  return [text.slice(0, at), number, text.slice(at + number.length)];
}

function OrderHeading({ text, number }: { text: string; number: string }) {
  const [before, kept, after] = headingParts(text, number);
  return (
    <h1 className={`${textStyles.pageTitleCompact} sm:text-3xl`}>
      {before}
      {kept === "" ? null : <span className="whitespace-nowrap">{kept}</span>}
      {after}
    </h1>
  );
}

/** One row of the totals list above the payable total; `id` is its React key. */
export interface TotalsRow {
  id: string;
  label: string;
  value: string;
}

/**
 * The totals rows above the payable total. The delivery row shows the snapshot's own wording (Free, or paid to the carrier
 * on delivery); without a snapshot (an order placed before shipping existed) a zero is left out as before. Not money math,
 * a display rule. The discount rows follow the one display rule of discounts plan 11 (`lib/discount-lines.ts`): gross lines
 * and shipping, then the savings. Each row has a stable id (its React key): a legacy order's discount label is the shop's
 * own text and may repeat another row's label.
 */
export function orderTotalsRows(t: Translator, order: Order, money: MoneyText): TotalsRow[] {
  return [
    { id: "subtotal", label: t("order.totals.subtotal"), value: money(order.subtotal) },
    ...(order.shipping !== null
      ? [
          {
            id: "shipping",
            label: t("order.totals.shipping"),
            value: orderShippingPriceText(t, order.shipping, money),
          },
        ]
      : order.shippingTotal.amount === 0
        ? []
        : [
            {
              id: "shipping",
              label: t("order.totals.shipping"),
              value: money(order.shippingTotal),
            },
          ]),
    ...orderDiscountRows(t, order, money).map((row) => ({ ...row, id: `discount-${row.id}` })),
    ...(order.taxTotal.amount === 0
      ? []
      : [{ id: "tax", label: t("order.totals.tax"), value: money(order.taxTotal) }]),
  ];
}

/** A line's share of the discount, as informational detail (never added up); nothing without one. */
function LineDiscountDetail({ detail }: { detail: DetailRow | null }) {
  if (detail === null) return null;
  return (
    <div className="flex gap-2 text-sm text-muted-foreground">
      <dt>{detail.label}</dt>
      <dd>{detail.value}</dd>
    </div>
  );
}

export function OrderDetailsView({
  order,
  t,
  locale,
  shop,
  cancel,
  onAskCancel,
  onKeepOrder,
  onConfirmCancel,
  payment = null,
  afterHeading = null,
}: OrderDetailsViewProps) {
  const money: MoneyText = (value, display) => orderMoney(value, shop, locale, display);
  const status = t(orderStatusKey(order.status, order.paymentMethod));
  const totals = orderTotalsRows(t, order, money);
  const shippingDetail =
    order.shipping === null ? null : orderShippingDiscountDetail(t, order.shipping, order, money);
  const point = order.shipping?.destination ?? null;
  // The four contact fields are null together once the contact data was erased (retention or a privacy request).
  const contactErased = order.contact.email === null;
  return (
    <div className="flex flex-col gap-6">
      {/* The last funnel step while the order still waits for its payment; a paid or closed order is history, not a step. */}
      {order.status === "awaiting_payment" ? (
        <CheckoutSteps t={t} locale={locale} current="order" />
      ) : null}
      <OrderHeading text={t("order.heading", { number: order.number })} number={order.number} />
      {/* Always mounted (a live region); while empty it takes no room, not even the gap above it (review D-10). */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        id={CANCEL_FOCUS_IDS.status}
        tabIndex={-1}
        className="min-h-6 rounded-control empty:-mt-6 empty:min-h-0 text-muted-foreground outline-offset-2 focus:outline-2 focus:outline-ring"
      >
        {cancel.done ? t("order.cancel.done") : ""}
      </div>
      <dl className="flex max-w-md flex-col gap-2 text-foreground">
        <div className="flex flex-wrap items-center gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("order.status.label")}</dt>
          <dd>
            <Badge variant={STATUS_BADGE[order.status] ?? "neutral"}>{status}</Badge>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-6">
          <dt className="w-40 text-muted-foreground">{t("order.placedAt")}</dt>
          <dd>{formatDateTime(order.placedAt, locale)}</dd>
        </div>
        {order.paymentMethod == null ? null : (
          <div className="flex flex-wrap gap-x-6">
            <dt className="w-40 text-muted-foreground">{t("payment.method.label")}</dt>
            <dd>{t(paymentMethodKey(order.paymentMethod))}</dd>
          </div>
        )}
      </dl>
      {afterHeading}

      {/* A COD order is paid to the carrier: its own block, never the online section or the payment deadline. */}
      {isCodOrder(order) ? (
        <CodOrderPaymentView t={t} status={order.status} totalText={money(order.total)} />
      ) : payment !== null ? (
        payment
      ) : order.status === "awaiting_payment" ? (
        <Alert variant="info" title={t("order.payment.title")}>
          <p>{t("order.payment.awaiting", { time: formatDateTime(order.expiresAt, locale) })}</p>
        </Alert>
      ) : null}

      {canCancel(order) ? (
        <div className="flex flex-col gap-3">
          {cancel.failure === null ? null : (
            <Alert variant="danger">{failureText(t, cancel.failure)}</Alert>
          )}
          {cancel.confirming ? (
            <div className="flex flex-col gap-3" aria-busy={cancel.pending}>
              <p id="order-cancel-question" className="text-foreground">
                {t("order.cancel.question")}
              </p>
              <div className="flex flex-wrap gap-3">
                <Button
                  variant="danger"
                  onClick={onConfirmCancel}
                  disabled={cancel.pending}
                  aria-describedby="order-cancel-question"
                >
                  {cancel.pending ? t("order.cancel.pending") : t("order.cancel.yes")}
                </Button>
                <Button
                  id={CANCEL_FOCUS_IDS.keep}
                  variant="secondary"
                  onClick={onKeepOrder}
                  disabled={cancel.pending}
                  aria-describedby="order-cancel-question"
                >
                  {t("order.cancel.no")}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              id={CANCEL_FOCUS_IDS.ask}
              variant="secondary"
              className="self-start"
              onClick={onAskCancel}
            >
              {t("order.cancel")}
            </Button>
          )}
        </div>
      ) : cancel.failure === null ? null : (
        <Alert variant="danger">{failureText(t, cancel.failure)}</Alert>
      )}

      <section aria-labelledby="order-items-heading" className="flex flex-col gap-3">
        <h2 id="order-items-heading" className={textStyles.sectionTitle}>
          {t("order.items.title")}
        </h2>
        <ul aria-label={t("order.items.label")} className="flex flex-col gap-3">
          {order.items.map((item, index) => (
            <li key={`${item.sku}-${String(index)}`}>
              <Card className="flex flex-wrap justify-between gap-4 p-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <h3 className={textStyles.itemTitle}>{item.productTitle}</h3>
                  {item.variantTitle === null ? null : (
                    <p className="text-sm text-muted-foreground">{item.variantTitle}</p>
                  )}
                  {item.optionValues.length === 0 ? null : (
                    <ul className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                      {item.optionValues.map((choice) => (
                        <li key={choice.option}>
                          {t("cart.line.option", { option: choice.option, value: choice.value })}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-sm text-muted-foreground">
                    {t("product.sku", { sku: item.sku })}
                  </p>
                  <p className="text-sm text-foreground">
                    {t("order.item.quantity", { count: item.quantity })}
                  </p>
                </div>
                <dl className="flex flex-col items-end gap-1 text-foreground tabular-nums">
                  <div className="flex gap-2">
                    <dt className="text-sm text-muted-foreground">{t("order.item.unitPrice")}</dt>
                    <dd>{money(item.unitPrice)}</dd>
                  </div>
                  <div className="flex gap-2 font-semibold">
                    <dt className="text-sm text-muted-foreground">{t("order.item.total")}</dt>
                    <dd>{money(item.lineTotal)}</dd>
                  </div>
                  <LineDiscountDetail detail={orderLineDiscountDetail(t, item, order, money)} />
                </dl>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="order-totals-heading" className="flex flex-col gap-3">
        <h2 id="order-totals-heading" className={textStyles.sectionTitle}>
          {t("order.totals.title")}
        </h2>
        <dl className="flex max-w-sm flex-col gap-1 text-foreground tabular-nums">
          {totals.map((row) => (
            <div key={row.id} className="flex justify-between gap-6">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="text-end">{row.value}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-6 font-semibold">
            <dt>{t("order.totals.total")}</dt>
            <dd>{money(order.total)}</dd>
          </div>
        </dl>
      </section>

      {order.shipping === null ? null : (
        <section aria-labelledby="order-shipping-heading" className="flex flex-col gap-3">
          <h2 id="order-shipping-heading" className={textStyles.sectionTitle}>
            {t("order.shipping.title")}
          </h2>
          <dl className="flex max-w-xl flex-col gap-2 text-foreground">
            <div className="flex flex-wrap gap-x-6">
              <dt className="w-40 text-muted-foreground">{t("order.shipping.method")}</dt>
              <dd>{order.shipping.title}</dd>
            </div>
            <div className="flex flex-wrap gap-x-6">
              <dt className="w-40 text-muted-foreground">{t("order.shipping.price")}</dt>
              <dd>{orderShippingPriceText(t, order.shipping, money)}</dd>
            </div>
            {shippingDetail === null ? null : (
              <div className="flex flex-wrap gap-x-6">
                <dt className="w-40 text-muted-foreground">{shippingDetail.label}</dt>
                <dd>{shippingDetail.value}</dd>
              </div>
            )}
            {point === null ? null : (
              <div className="flex flex-wrap gap-x-6">
                <dt className="w-40 text-muted-foreground">{t("order.shipping.point")}</dt>
                <dd className="min-w-0 break-words">
                  {t("order.shipping.pointValue", {
                    kind: t(pickupKindKey(point.kind)),
                    number: point.number,
                    city: point.cityName,
                    description: point.description,
                  })}
                </dd>
              </div>
            )}
          </dl>
          {order.shipments.length === 0 ? null : (
            <section aria-labelledby="order-shipments-heading" className="flex flex-col gap-2">
              <h3 id="order-shipments-heading" className={textStyles.itemTitle}>
                {t("order.shipments.title")}
              </h3>
              <ul aria-label={t("order.shipments.label")} className="flex flex-col gap-2">
                {order.shipments.map((shipment, index) => (
                  <li key={`${shipment.trackingNumber}-${String(index)}`}>
                    <Card className="p-4">
                      <dl className="flex flex-col gap-2 text-foreground">
                        <div className="flex flex-wrap gap-x-6">
                          <dt className="w-40 text-muted-foreground">
                            {t("order.shipment.tracking")}
                          </dt>
                          {/* The number as the carrier gave it: a code, never translated. */}
                          <dd className="break-all">{shipment.trackingNumber}</dd>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-6">
                          <dt className="w-40 text-muted-foreground">
                            {t("order.shipment.status")}
                          </dt>
                          <dd>
                            <Badge variant={SHIPMENT_BADGE[shipment.status] ?? "neutral"}>
                              {t(shipmentStatusKey(shipment.status))}
                            </Badge>
                          </dd>
                        </div>
                      </dl>
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </section>
      )}

      <section aria-labelledby="order-contact-heading" className="flex flex-col gap-2">
        <h2 id="order-contact-heading" className={textStyles.sectionTitle}>
          {t("order.contact.title")}
        </h2>
        {contactErased ? (
          <p className="text-muted-foreground">{t("order.contact.erased")}</p>
        ) : (
          <>
            <p className="text-foreground">
              {order.contact.firstName} {order.contact.lastName}
            </p>
            <p className="break-all text-foreground">{order.contact.email}</p>
            {order.contact.phone === null ? null : (
              <p className="text-foreground">
                {storedPhoneDisplay(order.contact.phone, checkoutConfig.phoneDefaultCountry)}
              </p>
            )}
          </>
        )}
      </section>

      {order.shippingAddress === null || point !== null || contactErased ? null : (
        <section aria-labelledby="order-address-heading" className="flex flex-col gap-2">
          <h2 id="order-address-heading" className={textStyles.sectionTitle}>
            {t("order.address.title")}
          </h2>
          <address className="flex flex-col not-italic text-foreground">
            {addressLines(order.shippingAddress, locale).map((line, index) => (
              <span key={`${String(index)}-${line}`}>{line}</span>
            ))}
          </address>
        </section>
      )}

      {order.history.length === 0 ? null : (
        <section aria-labelledby="order-history-heading" className="flex flex-col gap-2">
          <h2 id="order-history-heading" className={textStyles.sectionTitle}>
            {t("order.history.title")}
          </h2>
          <ol className="flex flex-col gap-1 text-foreground">
            {order.history.map((entry, index) => (
              <li key={`${entry.at}-${String(index)}`}>
                {t("order.history.entry", {
                  status: t(orderStatusKey(entry.status, order.paymentMethod)),
                  time: formatDateTime(entry.at, locale),
                })}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
