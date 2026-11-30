import type { AdminOrder, OrderDiscountType } from "@fluxkit/api-client";
import { Alert, DescriptionList, type DescriptionListItem, type Translator } from "@fluxkit/ui";
import type { ReactNode } from "react";
import { isDiscountAllocationUnavailable, moneyText, type MoneyContext } from "./order-view";

/*
 * The order's discount snapshot (discounts plan 9 and 11): source, code, type, the definition's id and revision, and the
 * savings, read from core order history, so it shows the same with the discount feature on, off or deleted. No link to the
 * feature's screens yet (PR 5 adds it through the feature registry). A legacy order says its allocation is unavailable; a
 * code-free order shows no panel.
 */

const DISCOUNT_TYPES: readonly OrderDiscountType[] = ["percentage", "fixed", "free_shipping"];

function typeKey(type: OrderDiscountType): string {
  return DISCOUNT_TYPES.includes(type)
    ? `order.discount.type.${type}`
    : "order.discount.type.unknown";
}

/**
 * The content of the order's Discount section, or `null` when the order has none to show (a code-free order). A function,
 * not a component, so the caller can leave the whole section out.
 */
export function orderDiscountPanel(
  order: AdminOrder,
  t: Translator,
  money: MoneyContext,
): ReactNode | null {
  const snapshot = order.discounts[0];
  if (snapshot === undefined) {
    if (order.discountTotal.amount === 0 || !isDiscountAllocationUnavailable(order)) return null;
    return <Alert variant="info">{t("order.discount.allocationUnavailable")}</Alert>;
  }
  const items: DescriptionListItem[] = [
    { id: "source", term: t("order.discount.source"), description: snapshot.source },
    {
      id: "code",
      term: t("order.discount.code"),
      description: <span className="break-all">{snapshot.code}</span>,
    },
    { id: "type", term: t("order.discount.type"), description: t(typeKey(snapshot.type)) },
    {
      id: "sourceId",
      term: t("order.discount.sourceId"),
      description: <span className="break-all">{snapshot.sourceId}</span>,
    },
    {
      id: "revision",
      term: t("order.discount.revision"),
      description: new Intl.NumberFormat(money.locale).format(snapshot.revision),
    },
    {
      id: "merchandise",
      term: t("order.discount.merchandise"),
      description: moneyText(snapshot.merchandiseAmount, money),
    },
    {
      id: "shipping",
      term: t("order.discount.shipping"),
      description: moneyText(snapshot.shippingAmount, money),
    },
  ];
  return <DescriptionList items={items} />;
}
