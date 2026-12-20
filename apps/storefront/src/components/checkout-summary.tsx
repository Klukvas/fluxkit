import type { Cart, CartLine } from "@fluxkit/api-client";
import { Alert, Badge, Button, Card, textStyles } from "@fluxkit/ui";
import Link from "next/link";
import {
  hasPriceChange,
  lineFlags,
  noticeMoney,
  cartLineAnchor,
  hasLimitProblem,
  lineName,
  quantityProblemText,
  quantityProblems,
} from "../lib/cart-model";
import { sameLines } from "../lib/checkout-store";
import { localizedHref } from "../lib/locale-path";
import { formatMoney, type MoneyText } from "../lib/money";
import {
  deliveryPlan,
  isDeliveryActive,
  isOrderable,
  type ShippingState,
} from "../lib/shipping-model";
import { shippingPriceText } from "../lib/shipping-text";
import { BlockingBadge } from "./blocking-badge";
import { CheckoutDiscountNotes, CheckoutDiscountRows } from "./checkout-discount";
import type { ReactNode } from "react";
import type { CheckoutBlock, CheckoutState } from "../lib/checkout-store";
import type { Locale, Translator } from "@fluxkit/ui";
import { ChevronDownIcon } from "./icons";
import { focusRing } from "./styles";
import { StoreTrustBar } from "./trust-bar";

const SUMMARY_DETAILS_ID = "checkout-summary-details";

/** The stock warning's sentence: the submit button names it as its description while the warning is shown. */
export const STOCK_WARNING_ID = "checkout-stock-warning";
/**
 * The confirmation the checkout waits for (prices changed, a new total, a new delivery price; one at a time): the bar's
 * "Review" scrolls to it and focuses it (UX plan 2026-12-09, review finding 3).
 */
export const CONFIRM_ALERT_ID = "checkout-confirm-alert";
const confirmTarget = `rounded-control outline-offset-2 focus:outline-2 focus:outline-ring`;

/**
 * The lines the checkout would refuse for stock (the cart's `insufficientStock`, plan 2026-11-03; review SQ-02) or for
 * their variant's order limit (ADR 0072; `lineQuantityProblem`), shown as soon as the page loads, above the form, so the
 * shopper learns it before filling the form in: each line links to itself in the cart with what to do (the count only
 * when the API gives one). The title speaks of stock only while every listed line is a stock problem. The submit stays
 * enabled: the server judges the order (a refusal names the lines and reads the cart again), and a hint can be older than
 * the stock or the limit.
 */
export function StockWarningsView({
  cart,
  t,
  locale,
}: {
  cart: Cart;
  t: Translator;
  locale: Locale;
}) {
  const lines = quantityProblems(cart);
  if (lines.length === 0) return null;
  const title = hasLimitProblem(lines) ? "checkout.quantity.title" : "checkout.stock.title";
  return (
    // Red: these lines must change before the order can be placed (colour review C2: amber is only "worth knowing").
    <Alert variant="danger" title={t(title)}>
      <p id={STOCK_WARNING_ID}>{t("checkout.stock.description")}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {lines.map(({ line, problem }) => (
          <li key={line.variantId} className="flex flex-wrap gap-x-2">
            <Link
              href={localizedHref(locale, `/cart#${cartLineAnchor(line.variantId)}`)}
              className={`inline-flex min-h-6 items-center underline underline-offset-4 ${focusRing}`}
            >
              {lineName(line)}
            </Link>
            <span>{quantityProblemText(t, problem)}</span>
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function SummaryLine({
  line,
  index,
  cart,
  refusal,
  t,
  locale,
  exponent,
}: {
  line: CartLine;
  index: number;
  cart: Cart;
  refusal: string | null;
  t: Translator;
  locale: Locale;
  exponent: number;
}) {
  const flags = lineFlags(line);
  const refusalId = `checkout-line-${String(index)}-refusal`;
  return (
    <li aria-describedby={refusal === null ? undefined : refusalId}>
      <Card className="flex flex-col gap-1 p-3">
        <div className="flex justify-between gap-4">
          <h3 className={textStyles.itemTitle}>{line.title}</h3>
          {line.lineTotal === null ? null : (
            <p className="shrink-0 text-foreground tabular-nums">
              {formatMoney(line.lineTotal, exponent, locale)}
            </p>
          )}
        </div>
        {line.optionValues.length === 0 ? null : (
          <ul className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
            {line.optionValues.map((choice) => (
              <li key={choice.option}>
                {t("cart.line.option", { option: choice.option, value: choice.value })}
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">
          {t("checkout.summary.quantity", { count: line.quantity })}
        </p>
        {flags.priceChanged !== null && line.unitPrice !== null ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <Badge variant="warning">{t("cart.notice.priceChanged")}</Badge>
            <span>
              {t("cart.notice.priceChanged.detail", {
                previous: noticeMoney(flags.priceChanged, cart.total.currency, exponent, locale),
                current: formatMoney(line.unitPrice, exponent, locale),
              })}
            </span>
          </p>
        ) : null}
        {flags.unavailable ? <BlockingBadge>{t("cart.notice.unavailable")}</BlockingBadge> : null}
        {flags.outOfStock ? <BlockingBadge>{t("availability.out_of_stock")}</BlockingBadge> : null}
        {flags.outOfRange ? <BlockingBadge>{t("cart.notice.outOfRange")}</BlockingBadge> : null}
        {refusal === null ? null : (
          <p id={refusalId} className="text-sm text-danger">
            {t("checkout.line.refused", { message: refusal })}
          </p>
        )}
      </Card>
    </li>
  );
}

interface CheckoutSummaryProps {
  t: Translator;
  locale: Locale;
  exponent: number;
  checkout: CheckoutState;
  shipping: ShippingState;
  summaryOpen?: boolean | undefined;
  onSummaryOpenChange?: (open: boolean) => void;
  onAcknowledge: () => void;
  onConfirmTotal: () => void;
  onConfirmShipping: () => void;
  codeControl?: ReactNode;
  cart: Cart;
  methodCode: string;
  block: CheckoutBlock | null;
  totalText: string;
}

export function CheckoutSummary(props: CheckoutSummaryProps) {
  const { t, locale, exponent, checkout, shipping, cart, methodCode, block, totalText } = props;
  const plan = deliveryPlan(cart, shipping, methodCode);
  const deliveryActive = isDeliveryActive(cart, shipping);
  const deliveryOptions = shipping.answer?.options ?? [];
  const shownOption = deliveryOptions.find((option) => option.methodCode === methodCode);
  const shown = isOrderable(shownOption) ? shownOption : null;
  const money: MoneyText = (value, display) => formatMoney(value, exponent, locale, display);
  const itemsTotal = deliveryActive ? cart.subtotal : cart.total;
  const refusals =
    checkout.lineErrors !== null && sameLines(checkout.lineErrors.cart, cart)
      ? checkout.lineErrors.errors
      : [];
  const summaryShown =
    props.summaryOpen ?? (refusals.length > 0 || hasPriceChange(cart) || block === "confirmTotal");
  return (
    <section
      aria-labelledby="checkout-summary-heading"
      className="flex flex-col gap-4 lg:col-start-3 lg:row-start-1"
    >
      <h2 id="checkout-summary-heading" className={`${textStyles.sectionTitle} max-lg:hidden`}>
        {t("checkout.summary.title")}
      </h2>
      <h2 className="lg:hidden">
        <button
          type="button"
          aria-expanded={summaryShown}
          aria-controls={SUMMARY_DETAILS_ID}
          onClick={() => props.onSummaryOpenChange?.(!summaryShown)}
          className={`flex min-h-11 w-full items-center gap-3 rounded-control border-frame border-foreground bg-muted px-4 py-2 text-start text-foreground ${focusRing}`}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold">{t("checkout.summary.title")}</span>
            <span className="text-sm text-muted-foreground">
              {t("checkout.summary.toggleDetail", {
                items: t.plural("cart.count", cart.itemCount),
                total: totalText,
              })}
            </span>
          </span>
          <ChevronDownIcon
            className={`shrink-0 motion-safe:transition-transform ${summaryShown ? "rotate-180" : ""}`}
          />
        </button>
      </h2>
      {hasPriceChange(cart) ? (
        <div
          id={CONFIRM_ALERT_ID}
          tabIndex={-1}
          role="group"
          aria-label={t("cart.banner.title")}
          className={confirmTarget}
        >
          <Alert variant="warning" title={t("cart.banner.title")}>
            <p>{t("cart.banner.description")}</p>
            <Button className="mt-3" onClick={props.onAcknowledge}>
              {t("cart.banner.ok")}
            </Button>
          </Alert>
        </div>
      ) : null}
      {block === "confirmTotal" ? (
        <div
          id={CONFIRM_ALERT_ID}
          tabIndex={-1}
          role="group"
          aria-label={t("checkout.confirm.title")}
          className={confirmTarget}
        >
          <Alert variant="warning" title={t("checkout.confirm.title")}>
            <p>
              {t("checkout.confirm.total", {
                total: money(plan.kind === "ship" ? plan.total : itemsTotal),
              })}
            </p>
            <Button className="mt-3" onClick={props.onConfirmTotal}>
              {t("checkout.confirm.button")}
            </Button>
          </Alert>
        </div>
      ) : null}
      {block === "confirmShipping" && plan.kind === "ship" && checkout.shippingConsent !== null ? (
        <div
          id={CONFIRM_ALERT_ID}
          tabIndex={-1}
          role="group"
          aria-label={t("checkout.shippingChanged.title")}
          className={confirmTarget}
        >
          <Alert variant="warning" title={t("checkout.shippingChanged.title")}>
            <p>
              {t("checkout.shippingChanged.body", {
                method: plan.option.title,
                price: shippingPriceText(t, plan.option, money),
                total: money(plan.total),
                previousTotal: money(checkout.shippingConsent.previousTotal),
              })}
            </p>
            <Button className="mt-3" onClick={props.onConfirmShipping}>
              {t("checkout.shippingChanged.button")}
            </Button>
          </Alert>
        </div>
      ) : null}
      {checkout.shippingConsent !== null &&
      plan.kind === "blocked" &&
      plan.reason === "unavailable" ? (
        <Alert variant="warning" title={t("checkout.shippingChanged.title")}>
          <p>
            {t("checkout.shippingChanged.unavailable", {
              method:
                deliveryOptions.find(
                  (option) => option.methodCode === checkout.shippingConsent?.methodCode,
                )?.title ?? checkout.shippingConsent.methodCode,
            })}
          </p>
        </Alert>
      ) : null}
      {block === "notPurchasable" ? (
        <Alert variant="danger">
          <p>{t("checkout.blocked.notPurchasable")}</p>
        </Alert>
      ) : null}
      <div
        id={SUMMARY_DETAILS_ID}
        className={`flex flex-col gap-4${summaryShown ? "" : " max-lg:hidden"}`}
      >
        <ul aria-label={t("checkout.summary.lines.label")} className="flex flex-col gap-2">
          {cart.lines.map((line, index) => {
            const refusal = refusals.find((error) => error.index === index);
            return (
              <SummaryLine
                key={line.variantId}
                line={line}
                index={index}
                cart={cart}
                refusal={refusal === undefined ? null : t(refusal.messageKey)}
                t={t}
                locale={locale}
                exponent={exponent}
              />
            );
          })}
        </ul>
        {/* Tabular digits: the amounts change in place when the delivery method changes, and must not jiggle. */}
        <dl className="flex flex-col gap-1 text-foreground tabular-nums">
          <div className="flex justify-between gap-6">
            <dt className="text-muted-foreground">{t("cart.summary.items")}</dt>
            <dd>{t.plural("cart.count", cart.itemCount)}</dd>
          </div>
          <div className="flex justify-between gap-6">
            <dt className="text-muted-foreground">{t("cart.summary.subtotal")}</dt>
            <dd>
              {money(
                deliveryActive && shipping.answer !== null
                  ? shipping.answer.subtotal
                  : cart.subtotal,
              )}
            </dd>
          </div>
          {deliveryActive ? (
            <div className="flex justify-between gap-6">
              <dt className="text-muted-foreground">{t("checkout.summary.shipping")}</dt>
              <dd className="text-end">
                {shown === null
                  ? t("checkout.summary.shipping.notChosen")
                  : shippingPriceText(t, shown, money)}
              </dd>
            </div>
          ) : null}
          <CheckoutDiscountRows
            cart={cart}
            shown={deliveryActive ? shown : null}
            money={money}
            t={t}
          />
          <div className="flex justify-between gap-6 font-semibold">
            <dt>{t("cart.summary.total")}</dt>
            <dd className="text-end">{totalText}</dd>
          </div>
        </dl>
        <CheckoutDiscountNotes
          cart={cart}
          shown={deliveryActive ? shown : null}
          money={money}
          t={t}
        />
        {props.codeControl}
        <Link
          href={localizedHref(locale, "/cart")}
          className={`self-start underline underline-offset-4 ${focusRing}`}
        >
          {t("checkout.summary.editCart")}
        </Link>
        <StoreTrustBar t={t} locale={locale} />
      </div>
    </section>
  );
}
