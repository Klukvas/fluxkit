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

const KEY = "order.expired";

/**
 * The body text: a cash-on-delivery order expires because it was not dispatched before its dispatch deadline, never
 * because a payment was missing, and nothing is due (ADR 0063 step 5). Expiry only leaves `awaiting_payment`, so a COD
 * order expires undispatched. Without `paymentMethod` (queued before it) the text is the one before.
 */
function bodyKey(variables: OrderClosedVariables): string {
  if (!isCodPaymentMethod(variables.paymentMethod)) return `${KEY}.body`;
  // The waybill came back before dispatch (step 5 review): "did not dispatch" would hide that a parcel went out.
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
 * `order.expired` (plan 6.3): no link (the order can no longer be paid) and no reason text in v1. Cash on delivery says
 * the dispatch deadline passed, not the payment one (ADR 0063 step 5).
 */
export const orderExpiredTemplate: EmailTemplate<OrderClosedVariables> = Object.freeze({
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
export class OrderExpiredEmailTemplate implements EmailTemplateProvider<OrderClosedVariables> {
  readonly template = orderExpiredTemplate;
  readonly catalogs = catalogsWithPrefix(BUILT_IN_EMAIL_CATALOGS, `${KEY}.`);
}
