import { Injectable, SetMetadata } from "@nestjs/common";
import {
  EMAIL_TEMPLATE_METADATA,
  emailTemplateMetadata,
  html,
  isCodPaymentMethod,
  type EmailRenderContext,
  type EmailRenderOutput,
  type EmailTemplate,
} from "@fluxkit/core";
import { headingHtml, noteHtml, paragraphHtml } from "./account-mail-parts.js";
import { BUILT_IN_EMAIL_CATALOGS, catalogsWithPrefix, formatMessage } from "./email-messages.js";
import { shopNameOf } from "./email-layout.js";
import type { EmailTemplateProvider } from "./email-template-provider.js";
import {
  paymentMethodParts,
  orderLinesHtml,
  orderLinesText,
  orderLinkParts,
  totalsHtml,
  totalsText,
  type TotalRow,
} from "./order-mail-parts.js";
import { formatOrderMoney } from "./order-mail-money.js";
import { formatUtcDateTime } from "./order-mail-time.js";
import {
  ORDER_PLACED_SAMPLE,
  orderPlacedVariablesSchema,
  type OrderPlacedVariables,
} from "./order-mail-variables.js";

const KEY = "order.placed";

/** The delivery sentence of the order: the pickup point, the delivery city or just the method; none without a method. */
function deliveryLines(context: EmailRenderContext, variables: OrderPlacedVariables): string[] {
  const { messages } = context;
  const { methodTitle, pickupPoint, city } = variables.delivery;
  const lines: string[] = [];
  if (methodTitle !== null) {
    lines.push(formatMessage(messages, `${KEY}.delivery_method`, { method: methodTitle }));
  }
  if (pickupPoint !== null) {
    lines.push(
      formatMessage(messages, `${KEY}.delivery_pickup`, {
        number: pickupPoint.number,
        city: pickupPoint.city,
        description: pickupPoint.description,
      }),
    );
  } else if (city !== null) {
    lines.push(formatMessage(messages, `${KEY}.delivery_city`, { city }));
  }
  return lines;
}

/**
 * The discount rows (discounts plan 11): gross subtotal and shipping above them, the payable total below. With the split of
 * a discount snapshot: the merchandise saving labelled with the code and the shipping saving, each only when not zero. A
 * legacy order (no split): the one discount line of the stored total. Savings are shown as reductions (the money
 * formatter's minus sign); no amount is computed. A code-free order has no row.
 */
function discountRows(context: EmailRenderContext, variables: OrderPlacedVariables): TotalRow[] {
  const { messages } = context;
  const split = variables.discountLines;
  if (split === undefined) {
    return variables.discount > 0
      ? [
          {
            label: formatMessage(messages, `${KEY}.discount`),
            amount: variables.discount,
            reduction: true,
          },
        ]
      : [];
  }
  return [
    ...(split.merchandise > 0
      ? [
          {
            label: formatMessage(messages, `${KEY}.discount_code`, { code: split.code }),
            amount: split.merchandise,
            reduction: true,
          },
        ]
      : []),
    ...(split.shipping > 0
      ? [
          {
            label: formatMessage(messages, `${KEY}.shipping_discount`),
            amount: split.shipping,
            reduction: true,
          },
        ]
      : []),
  ];
}

/**
 * What the shopper does about the payment. Cash on delivery (ADR 0063 step 5): pay the total on delivery, plus the carrier's
 * transfer fee note; never an online deadline, whatever `payBefore` holds (a COD `expires_at` is a dispatch deadline and is
 * not printed: a carrier hold may keep the order past it). Otherwise the payment deadline while it applies (as before).
 */
function paymentLines(context: EmailRenderContext, variables: OrderPlacedVariables): string[] {
  const { messages } = context;
  if (isCodPaymentMethod(variables.paymentMethod)) {
    return [
      formatMessage(messages, `${KEY}.cod_payment_notice`, {
        total: formatOrderMoney(variables.total, variables.currency),
      }),
      formatMessage(messages, `${KEY}.cod_fee_note`),
    ];
  }
  return variables.payBefore === null
    ? []
    : [
        formatMessage(messages, `${KEY}.payment_notice`, {
          deadline: formatUtcDateTime(variables.payBefore),
        }),
      ];
}

function render(variables: OrderPlacedVariables, context: EmailRenderContext): EmailRenderOutput {
  const method = paymentMethodParts(context, KEY, variables.paymentMethod);
  const { messages } = context;
  const shop = shopNameOf(context);
  const number = variables.orderNumber;
  const heading = formatMessage(messages, `${KEY}.heading`);
  const intro = formatMessage(messages, `${KEY}.intro`, { shop, number });
  const itemsHeading = formatMessage(messages, `${KEY}.items_heading`);
  const rows: TotalRow[] = [
    { label: formatMessage(messages, `${KEY}.subtotal`), amount: variables.subtotal },
    { label: formatMessage(messages, `${KEY}.shipping`), amount: variables.shipping },
    ...discountRows(context, variables),
    { label: formatMessage(messages, `${KEY}.total`), amount: variables.total, strong: true },
  ];
  const delivery = deliveryLines(context, variables);
  const deliveryHeading = formatMessage(messages, `${KEY}.delivery_heading`);
  const payment = paymentLines(context, variables);
  const link = orderLinkParts(context, KEY);
  return {
    subject: formatMessage(messages, `${KEY}.subject`, { shop, number }),
    html: html`${method.html}${headingHtml(context, heading)}${paragraphHtml(context, intro)}${paragraphHtml(
      context,
      itemsHeading,
    )}${orderLinesHtml(context, variables.lines, variables.currency, variables.moreLines)}${totalsHtml(
      context,
      rows,
      variables.currency,
    )}${
      delivery.length === 0
        ? html``
        : html`${paragraphHtml(context, deliveryHeading)}${delivery.map((line) =>
            paragraphHtml(context, line),
          )}`
    }${payment.map((line) => paragraphHtml(context, line))}${link.html}${noteHtml(
      context,
      formatMessage(messages, `${KEY}.note`, { shop }),
    )}`,
    text: [
      ...method.text,
      heading,
      "",
      intro,
      "",
      itemsHeading,
      ...orderLinesText(context, variables.lines, variables.currency, variables.moreLines),
      "",
      ...totalsText(rows, variables.currency),
      ...(delivery.length === 0 ? [] : ["", deliveryHeading, ...delivery]),
      ...(payment.length === 0 ? [] : ["", ...payment]),
      ...link.text,
      "",
      formatMessage(messages, `${KEY}.note`, { shop }),
    ].join("\n"),
  };
}

/**
 * `order.placed` (ADR 0031 decision 14, plan 6.3): the confirmation with the lines, totals, delivery and, while the
 * order awaits payment, the payment deadline; for cash on delivery the pay-on-delivery notice instead (ADR 0063 step 5).
 * The link to the order is `context.links.action` (a guest's link carries the derived token in the fragment; a customer's
 * goes to the account page).
 */
export const orderPlacedTemplate: EmailTemplate<OrderPlacedVariables> = Object.freeze({
  key: KEY,
  version: 1,
  category: "order",
  variablesSchema: orderPlacedVariablesSchema,
  sampleVariables: ORDER_PLACED_SAMPLE,
  // Every member: the number, amounts and texts the order already shows; no token or link is stored.
  displayVariables: Object.freeze([
    "orderNumber",
    "currency",
    "lines",
    "moreLines",
    "subtotal",
    "shipping",
    "discount",
    "discountLines",
    "total",
    "delivery",
    "payBefore",
  ]),
  render,
});

@Injectable()
@SetMetadata(EMAIL_TEMPLATE_METADATA, emailTemplateMetadata(KEY))
export class OrderPlacedEmailTemplate implements EmailTemplateProvider<OrderPlacedVariables> {
  readonly template = orderPlacedTemplate;
  readonly catalogs = catalogsWithPrefix(BUILT_IN_EMAIL_CATALOGS, `${KEY}.`);
}
