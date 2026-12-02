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
import { paymentMethodParts } from "./order-mail-parts.js";
import { orderClosedVariablesSchema, type OrderClosedVariables } from "./order-mail-variables.js";

const KEY = "order.cancelled";

/**
 * The body text: cash on delivery says that nothing is due (ADR 0063 step 5) and, for an order closed after dispatch (a
 * refused, returned or lost parcel), neither promises released stock (it was sold) nor a refund; it says the shop received
 * no payment on delivery, which stays true even if a payout arrives later. An undispatched order whose waybill came back
 * says so (`codParcelReturned`, step 5 review). Without these members (queued before them) the text is the one before.
 */
function bodyKey(variables: OrderClosedVariables): string {
  if (!isCodPaymentMethod(variables.paymentMethod)) return `${KEY}.body`;
  if (variables.codDispatched === true) return `${KEY}.cod_body_dispatched`;
  return variables.codParcelReturned === true ? `${KEY}.cod_body_returned` : `${KEY}.cod_body`;
}

function render(variables: OrderClosedVariables, context: EmailRenderContext): EmailRenderOutput {
  const method = paymentMethodParts(context, KEY, variables.paymentMethod);
  const { messages } = context;
  const shop = shopNameOf(context);
  const number = variables.orderNumber;
  const heading = formatMessage(messages, `${KEY}.heading`);
  const body = formatMessage(messages, bodyKey(variables), { shop, number });
  const note = formatMessage(messages, `${KEY}.note`, { shop });
  return {
    subject: formatMessage(messages, `${KEY}.subject`, { number }),
    html: html`${method.html}${headingHtml(context, heading)}${paragraphHtml(context, body)}${noteHtml(context, note)}`,
    text: [...method.text, heading, "", body, "", note].join("\n"),
  };
}

/**
 * `order.cancelled` (plan 6.3): no link (the order can no longer be paid) and no reason text in v1. Cash on delivery
 * distinguishes an order cancelled before dispatch (reserved items released) from one closed after it (ADR 0063 step 5).
 */
export const orderCancelledTemplate: EmailTemplate<OrderClosedVariables> = Object.freeze({
  key: KEY,
  version: 1,
  category: "order",
  variablesSchema: orderClosedVariablesSchema,
  sampleVariables: Object.freeze({ orderNumber: "7K3M-9QX2" }),
  displayVariables: Object.freeze(["orderNumber"]),
  render,
});

@Injectable()
@SetMetadata(EMAIL_TEMPLATE_METADATA, emailTemplateMetadata(KEY))
export class OrderCancelledEmailTemplate implements EmailTemplateProvider<OrderClosedVariables> {
  readonly template = orderCancelledTemplate;
  readonly catalogs = catalogsWithPrefix(BUILT_IN_EMAIL_CATALOGS, `${KEY}.`);
}
