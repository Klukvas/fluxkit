import type {
  CreateOutboundClient,
  LocateWebhook,
  ManagedProviderContext,
  ManagedProviderSecrets,
  PaymentProviderPort,
} from "@fluxkit/core";
import { parseWayForPayEnv } from "./config.js";
import { WayForPayHttp } from "./http.js";
import { UUID } from "./payload.js";
import { parseRawObject } from "./signature.js";
import { WayForPayPaymentProvider } from "./wayforpay-provider.js";

export const createOutboundClient = ((
  secrets: ManagedProviderSecrets,
  context: ManagedProviderContext,
): PaymentProviderPort & Required<Pick<PaymentProviderPort, "webhookAcknowledgement">> => {
  const config = parseWayForPayEnv({
    WAYFORPAY_MERCHANT_ACCOUNT: secrets.merchant_account,
    WAYFORPAY_SECRET_KEY: secrets.secret_key,
  });
  const provider = new WayForPayPaymentProvider(
    new WayForPayHttp({ ...config, transport: context.transport }),
    context.now,
  );
  return {
    code: provider.code,
    capabilities: provider.capabilities,
    createPayment: (input, signal, fence) => provider.createPayment(input, signal, fence),
    getPayment: (id, signal) => provider.getPayment(id, signal),
    refund: (input, signal, dispatch) => provider.refund(input, signal, dispatch),
    invalidatePayment: (id, signal) =>
      context.transport.start(signal, () => ({
        completion: provider.invalidatePayment(id, signal),
      })),
    buildCheckoutHandoff: (input, signal) =>
      context.transport.start(signal, () => ({
        completion: provider.buildCheckoutHandoff(input, signal),
      })),
    verifyWebhook: (input, signal) =>
      context.transport.start(signal, () => ({
        completion: provider.verifyWebhook(input, signal),
      })),
    webhookAcknowledgement: (fact, now) =>
      context.transport.start(new AbortController().signal, () => ({
        completion: provider.webhookAcknowledgement(fact, now),
      })),
  };
}) satisfies CreateOutboundClient<"payment">;

/** Bounded unverified hints only; the selected immutable credential version still verifies the raw body. */
export const locateWebhook: LocateWebhook = (input) => {
  if (!(input.rawBody instanceof Uint8Array)) return null;
  try {
    const reference = parseRawObject(input.rawBody).values.orderReference;
    return typeof reference === "string" && UUID.test(reference)
      ? { reference, providerPaymentId: reference }
      : null;
  } catch {
    return null;
  }
};
