import { Inject, Injectable, SetMetadata } from "@nestjs/common";
import {
  PAYMENT_PROVIDER_METADATA,
  paymentProviderMetadata,
  paymentProviderFailure,
  paymentProviderOk,
  PAYMENT_PROVIDER_TIMEOUT_MS,
  type CreatePaymentInput,
  type PaymentCreated,
  type PaymentCreateFence,
  type PaymentCheckoutHandoff,
  type PaymentProviderCapabilities,
  type PaymentProviderPort,
  type PaymentProviderResult,
  type PaymentWebhookInput,
  type PaymentWebhookAcknowledgement,
  type ProviderAbortSignal,
  type ProviderPaymentFact,
  type ProviderRefundStatus,
  type RefundInput,
  type IntegrationTransportGate,
} from "@fluxkit/core";
import { WAYFORPAY_VERSION } from "./config.js";
import { WayForPayHttp } from "./http.js";
import { basketOf, factOf, invoiceUrlValid, REFUND_FIELDS, trustedUrl, UUID } from "./payload.js";
import { majorAmountOf } from "./payload-money.js";
import {
  parseRawObject,
  scalarFields,
  signFields,
  signatureValid,
  unambiguousText,
} from "./signature.js";

export const WAYFORPAY_HTTP = Symbol("WAYFORPAY_HTTP");
export const WAYFORPAY_CLOCK = Symbol("WAYFORPAY_CLOCK");
export const WAYFORPAY_CAPABILITIES: PaymentProviderCapabilities = Object.freeze({
  currencies: Object.freeze(["UAH"]),
  partialRefunds: false,
  multipleRefunds: false,
  invalidateUnpaid: false,
  webhooks: true,
  formHandoff: false,
  referenceLookup: true,
});
/**
 * Owner decision 2026-11-30 (ADR 0062 Open question 8): once CREATE has started, its answer is read for up to this long
 * even after the API's call timeout, so a late invoice URL can still be recorded through the fenced recovery path. The
 * send starts at least `margin + 300 s` before the invoice expires, so `send + cap` stays before `expiresAt + margin`.
 */
export const WAYFORPAY_CREATE_READ_CAP_MS = 60_000;

/** The cap never ends a read before the API's own budget would have. */
function createReadCapMs(marginMs: number): number {
  return Math.max(WAYFORPAY_CREATE_READ_CAP_MS, marginMs);
}

const local = (code: string) => paymentProviderFailure("not_sent", { providerCodes: [code] });
const uncertain = () =>
  paymentProviderFailure("unavailable", { providerCodes: ["uncertain_response"] });

@Injectable()
@SetMetadata(PAYMENT_PROVIDER_METADATA, paymentProviderMetadata("wayforpay"))
export class WayForPayPaymentProvider implements PaymentProviderPort {
  readonly code = "wayforpay";
  readonly capabilities = WAYFORPAY_CAPABILITIES;
  constructor(
    @Inject(WAYFORPAY_HTTP) private readonly http: WayForPayHttp,
    @Inject(WAYFORPAY_CLOCK) private readonly clock: () => Date,
  ) {}

  async createPayment(
    input: CreatePaymentInput,
    signal: ProviderAbortSignal,
    fence?: PaymentCreateFence,
  ): Promise<PaymentProviderResult<PaymentCreated>> {
    if (signal.aborted) return local("aborted");
    if (fence === undefined) return local("create_dispatch_required");
    if (!Number.isSafeInteger(fence.marginMs) || fence.marginMs < PAYMENT_PROVIDER_TIMEOUT_MS)
      return local("invalid_create_margin");
    if (!UUID.test(input.paymentId)) return local("invalid_reference");
    if (input.amount.currency !== "UAH") return local("currency_not_supported");
    if (!Number.isSafeInteger(input.amount.amount) || input.amount.amount < 1)
      return local("invalid_amount");
    if (
      typeof input.description !== "string" ||
      [...input.description].length < 1 ||
      [...input.description].length > 280 ||
      !unambiguousText(input.description)
    )
      return local("invalid_description");
    const storefront = trustedUrl(input.returnUrl);
    if (storefront === undefined || trustedUrl(input.webhookUrl) === undefined)
      return local("invalid_trusted_url");
    const expiry = input.expiresAt.getTime();
    if (!Number.isFinite(expiry)) return local("invalid_expiry");
    const reference = input.paymentId;
    const amount = majorAmountOf(input.amount.amount);
    const basket = basketOf(input);
    const merchantAccount = this.http.merchantAccount;
    const serviceUrl = input.webhookUrl;
    const merchantDomainName = storefront.hostname;
    // ADR 0062 §3: margin = max(PAYMENT_PROVIDER_TIMEOUT_MS, the API's provider budget); the fence carries the API's value.
    const marginMs = Math.max(
      fence.marginMs,
      PAYMENT_PROVIDER_TIMEOUT_MS,
      this.http.providerTimeoutMs,
    );
    const exchange = await this.http.call(
      () => {
        const sendNow = this.clock().getTime();
        if (!Number.isSafeInteger(sendNow) || sendNow < 0) return local("invalid_clock");
        const orderDate = Math.floor(sendNow / 1000);
        const orderTimeout = Math.floor((expiry - sendNow - marginMs) / 1000);
        if (orderTimeout < 300) return local("payment_window_too_short");
        const merchantSignature = signFields(
          [
            merchantAccount,
            merchantDomainName,
            reference,
            String(orderDate),
            amount,
            "UAH",
            ...basket.productName,
            ...basket.productCount.map(String),
            ...basket.productPrice,
          ],
          this.http.secretKey,
        );
        return {
          transactionType: "CREATE_INVOICE",
          apiVersion: WAYFORPAY_VERSION,
          merchantAccount,
          merchantDomainName,
          orderReference: reference,
          orderDate,
          orderTimeout,
          amount,
          currency: "UAH",
          ...basket,
          serviceUrl,
          paymentSystems: "card;applePay;googlePay",
          merchantSignature,
        };
      },
      signal,
      fence.dispatch,
      createReadCapMs(marginMs),
    );
    if (!exchange.ok) return exchange;
    const { invoiceUrl, orderReference } = exchange.raw.values;
    return invoiceUrlValid(invoiceUrl) &&
      (orderReference === undefined || orderReference === reference)
      ? paymentProviderOk({ providerPaymentId: reference, redirectUrl: invoiceUrl })
      : uncertain();
  }

  async getPayment(
    id: string,
    signal: ProviderAbortSignal,
  ): Promise<PaymentProviderResult<ProviderPaymentFact>> {
    if (!UUID.test(id)) return local("invalid_provider_payment_id");
    const merchantAccount = this.http.merchantAccount;
    const exchange = await this.http.call(
      () => ({
        transactionType: "CHECK_STATUS",
        apiVersion: WAYFORPAY_VERSION,
        merchantAccount,
        orderReference: id,
        merchantSignature: signFields([merchantAccount, id], this.http.secretKey),
      }),
      signal,
    );
    if (!exchange.ok) return exchange;
    // 1127, generic 404 and unsigned errors never prove authenticated absence (S1 unknown).
    const fact = factOf(exchange.raw, merchantAccount, this.http.secretKey, id);
    return fact === undefined ? uncertain() : paymentProviderOk(fact);
  }

  async invalidatePayment(
    id: string,
    signal: ProviderAbortSignal,
  ): Promise<PaymentProviderResult<{ invalidated: boolean }>> {
    if (signal.aborted) return local("aborted");
    if (!UUID.test(id)) return local("invalid_provider_payment_id");
    return paymentProviderOk({ invalidated: false });
  }

  async buildCheckoutHandoff(
    input: CreatePaymentInput,
    signal: ProviderAbortSignal,
  ): Promise<PaymentProviderResult<PaymentCheckoutHandoff>> {
    void input;
    void signal;
    return local("handoff_unsupported");
  }

  async refund(
    input: RefundInput,
    signal: ProviderAbortSignal,
    dispatch?: IntegrationTransportGate,
  ): Promise<PaymentProviderResult<{ status: ProviderRefundStatus }>> {
    if (signal.aborted) return local("aborted");
    if (dispatch === undefined) return local("refund_dispatch_required");
    if (!input.full) return local("partial_refund_unsupported");
    if (!UUID.test(input.providerPaymentId) || !UUID.test(input.refundId))
      return local("invalid_reference");
    if (input.amount.currency !== "UAH") return local("currency_not_supported");
    if (!Number.isSafeInteger(input.amount.amount) || input.amount.amount < 1)
      return local("invalid_amount");
    const merchantAccount = this.http.merchantAccount;
    const reference = input.providerPaymentId;
    const amount = majorAmountOf(input.amount.amount);
    const exchange = await this.http.call(
      () => ({
        transactionType: "REFUND",
        apiVersion: WAYFORPAY_VERSION,
        merchantAccount,
        orderReference: reference,
        amount,
        currency: "UAH",
        comment: "order_refund",
        merchantSignature: signFields(
          [merchantAccount, reference, amount, "UAH"],
          this.http.secretKey,
        ),
      }),
      signal,
      dispatch,
    );
    if (!exchange.ok) return exchange;
    const fields = scalarFields(exchange.raw, REFUND_FIELDS);
    const values = exchange.raw.values;
    if (
      fields === undefined ||
      !signatureValid(fields, values.merchantSignature, this.http.secretKey) ||
      values.merchantAccount !== merchantAccount ||
      values.orderReference !== reference ||
      exchange.raw.scalars.reasonCode !== "1100"
    )
      return uncertain();
    // The refund response does not authenticate amount/currency; only this direct, claimed full request may use it.
    return values.transactionStatus === "Refunded"
      ? paymentProviderOk({ status: "succeeded" })
      : values.transactionStatus === "RefundInProcessing"
        ? paymentProviderOk({ status: "processing" })
        : uncertain();
  }

  async verifyWebhook(
    input: PaymentWebhookInput,
    signal: ProviderAbortSignal,
  ): Promise<PaymentProviderResult<ProviderPaymentFact>> {
    if (signal.aborted) return local("aborted");
    try {
      if (!(input.rawBody instanceof Uint8Array)) throw new TypeError("Invalid raw bytes");
      const fact = factOf(
        parseRawObject(input.rawBody),
        this.http.merchantAccount,
        this.http.secretKey,
      );
      return fact === undefined
        ? paymentProviderFailure("invalid_signature", { providerCodes: ["invalid_signed_body"] })
        : paymentProviderOk(fact);
    } catch {
      return paymentProviderFailure("invalid_signature", { providerCodes: ["malformed_body"] });
    }
  }

  async webhookAcknowledgement(
    fact: ProviderPaymentFact,
    now: number,
  ): Promise<PaymentProviderResult<PaymentWebhookAcknowledgement>> {
    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !UUID.test(fact.reference) ||
      fact.reference !== fact.providerPaymentId
    )
      return local("invalid_acknowledgement");
    return paymentProviderOk({
      orderReference: fact.reference,
      status: "accept",
      time: now,
      signature: signFields([fact.reference, "accept", String(now)], this.http.secretKey),
    });
  }
}
