import { Injectable, SetMetadata } from "@nestjs/common";
import {
  EMAIL_TEMPLATE_METADATA,
  emailTemplateMetadata,
  html,
  type EmailRenderContext,
  type EmailRenderOutput,
  type EmailTemplate,
} from "@fluxkit/core";
import { headingHtml, noteHtml, paragraphHtml } from "./account-mail-parts.js";
import { BUILT_IN_EMAIL_CATALOGS, catalogsWithPrefix, formatMessage } from "./email-messages.js";
import { shopNameOf } from "./email-layout.js";
import type { EmailTemplateProvider } from "./email-template-provider.js";
import { formatOrderMoney } from "./order-mail-money.js";
import { orderLinkParts } from "./order-mail-parts.js";
import {
  orderCodDispatchedVariablesSchema,
  type OrderCodDispatchedVariables,
} from "./order-mail-variables.js";

const KEY = "order.cod_dispatched";

function render(
  variables: OrderCodDispatchedVariables,
  context: EmailRenderContext,
): EmailRenderOutput {
  const { messages } = context;
  const shop = shopNameOf(context);
  const number = variables.orderNumber;
  const heading = formatMessage(messages, `${KEY}.heading`);
  const body =
    variables.carrierTitle === null
      ? formatMessage(messages, `${KEY}.body_without_carrier`, { shop, number })
      : formatMessage(messages, `${KEY}.body`, { shop, number, carrier: variables.carrierTitle });
  const payment = formatMessage(messages, `${KEY}.payment`, {
    total: formatOrderMoney(variables.total, variables.currency),
  });
  const fee = formatMessage(messages, `${KEY}.fee_note`);
  const tracking =
    variables.trackingNumber === null
      ? []
      : [
          formatMessage(messages, `${KEY}.tracking`, { trackingNumber: variables.trackingNumber }),
          formatMessage(messages, `${KEY}.tracking_hint`),
        ];
  const link = orderLinkParts(context, KEY);
  const note = formatMessage(messages, `${KEY}.note`, { shop });
  return {
    subject: formatMessage(messages, `${KEY}.subject`, { number }),
    html: html`${headingHtml(context, heading)}${paragraphHtml(context, body)}${paragraphHtml(
      context,
      payment,
    )}${paragraphHtml(context, fee)}${tracking.map((line) => paragraphHtml(context, line))}${
      link.html
    }${noteHtml(context, note)}`,
    text: [
      heading,
      "",
      body,
      "",
      payment,
      fee,
      ...(tracking.length === 0 ? [] : ["", ...tracking]),
      ...link.text,
      "",
      note,
    ].join("\n"),
  };
}

/**
 * `order.cod_dispatched` (ADR 0063 step 5): a cash-on-delivery order was dispatched (the explicit dispatch event, not the
 * label). The parcel is on its way and the shopper pays the total on delivery; the carrier's transfer fee is separate
 * and never computed here (owner quiz 8). The tracking number of the pinned waybill when it has one.
 */
export const orderCodDispatchedTemplate: EmailTemplate<OrderCodDispatchedVariables> = Object.freeze(
  {
    key: KEY,
    version: 1,
    category: "order",
    variablesSchema: orderCodDispatchedVariablesSchema,
    sampleVariables: Object.freeze({
      orderNumber: "7K3M-9QX2",
      currency: "UAH",
      total: 248_000,
      carrierTitle: "Sample carrier",
      trackingNumber: "20450000000000",
    }),
    displayVariables: Object.freeze([
      "orderNumber",
      "currency",
      "total",
      "carrierTitle",
      "trackingNumber",
    ]),
    render,
  },
);

@Injectable()
@SetMetadata(EMAIL_TEMPLATE_METADATA, emailTemplateMetadata(KEY))
export class OrderCodDispatchedEmailTemplate implements EmailTemplateProvider<OrderCodDispatchedVariables> {
  readonly template = orderCodDispatchedTemplate;
  readonly catalogs = catalogsWithPrefix(BUILT_IN_EMAIL_CATALOGS, `${KEY}.`);
}
