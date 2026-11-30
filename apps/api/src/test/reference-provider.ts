import { Injectable, Module, SetMetadata } from "@nestjs/common";
import {
  PAYMENT_PROVIDER_METADATA,
  paymentProviderMetadata,
  paymentProviderOk,
  paymentProviderFailure,
  type CreatePaymentInput,
  type IntegrationTransportGate,
  type PaymentProviderResult,
  type ProviderAbortSignal,
  type ProviderRefundStatus,
  type RefundInput,
  type ProviderPaymentFact,
  type ProviderPaymentStatus,
  type PaymentWebhookInput,
  type PaymentProviderPort,
} from "@fluxkit/core";
import {
  TestPaymentProvider,
  signedTestWebhook,
  type TestPaymentWebhookBody,
} from "./test-payment-provider.js";
import { STATUS_PRECEDENCE_PROVIDER } from "../payments/payment-observation-policy.js";
import type { LoadedPaymentProvider } from "../payments/registry/index.js";

/** The raw word a fixture state is reported with; an unpaid invoice is InProcessing (`Pending` is a vendor state of its own). */
const RAW_STATUS = {
  created: "InProcessing",
  processing: "InProcessing",
  authorized: "WaitingAuthComplete",
  succeeded: "Approved",
  failed: "Declined",
  expired: "Expired",
  reversed: "Voided",
} as const;

/** Mirrors the real adapter's table (packages/providers/wayforpay/src/payload.ts): any other raw word is `null`. */
const ADAPTER_STATUSES: Readonly<Record<string, ProviderPaymentStatus>> = Object.freeze({
  InProcessing: "processing",
  Pending: "processing",
  WaitingAuthComplete: "authorized",
  Approved: "succeeded",
  Expired: "expired",
  Declined: "failed",
});

function statusOfRaw(raw: string): ProviderPaymentStatus | null {
  return Object.hasOwn(ADAPTER_STATUSES, raw) ? (ADAPTER_STATUSES[raw] ?? null) : null;
}

/** Synthetic authenticated fields; clocks and aggregate refunds deliberately remain outside the signature. */
function authenticatedBody(body: TestPaymentWebhookBody): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      invoiceId: body.invoiceId,
      reference: body.reference,
      status: body.status,
      amount: body.amount,
      ccy: body.ccy,
      errCode: body.errCode,
      paymentInfo: body.paymentInfo,
      modifiedDate: new Date(0).toISOString(),
      finalAmount: null,
      cancelList: [],
    }),
  );
}

/** TEST ONLY: synthetic WayForPay-shaped facts, never a vendor protocol or live-evidence fixture. */
@Injectable()
@SetMetadata(PAYMENT_PROVIDER_METADATA, paymentProviderMetadata(STATUS_PRECEDENCE_PROVIDER))
export class ReferenceTestPaymentProvider implements PaymentProviderPort {
  readonly source = new TestPaymentProvider();
  readonly code = STATUS_PRECEDENCE_PROVIDER;
  get capabilities() {
    return {
      ...this.source.capabilities,
      referenceLookup: true,
      partialRefunds: false,
      multipleRefunds: false,
      invalidateUnpaid: false,
    };
  }

  /** TEST ONLY barriers at the last dispatch and after a remote effect; neither is vendor evidence. */
  beforeCreateGate: (() => Promise<void>) | undefined;
  afterCreateTransport: (() => Promise<void>) | undefined;
  authenticatedAbsence = true;

  async createPayment(
    input: CreatePaymentInput,
    signal: ProviderAbortSignal,
    fence?: Parameters<PaymentProviderPort["createPayment"]>[2],
  ) {
    await this.beforeCreateGate?.();
    const issue = async () => {
      const started = this.source.createPayment(input, signal);
      // The source normally creates synchronously; preserve discoverability if its answer is later lost.
      this.prebindFixture(input.paymentId);
      const answer = await started;
      this.prebindFixture(input.paymentId);
      await this.afterCreateTransport?.();
      return answer.ok
        ? paymentProviderOk({
            providerPaymentId: input.paymentId,
            redirectUrl: `https://secure.wayforpay.com/invoice/${input.paymentId}`,
          })
        : answer;
    };
    return fence === undefined
      ? issue()
      : fence.dispatch.start(signal, () => ({ completion: issue() }));
  }

  private prebindFixture(id: string): void {
    const index = this.source.invoices.findIndex((invoice) => invoice.reference === id);
    const invoice = this.source.invoices[index];
    if (invoice !== undefined)
      this.source.invoices.splice(index, 1, { ...invoice, providerPaymentId: id });
  }

  factOf(id: string): ProviderPaymentFact {
    const invoice = this.source.invoice(id);
    const providerStatus = invoice.rawStatusOverride ?? RAW_STATUS[invoice.status];
    return {
      ...this.source.factOf(id),
      providerStatus,
      status: statusOfRaw(providerStatus),
      modifiedAt: new Date(0),
      finalAmount: null,
      refunds: [],
    };
  }

  async getPayment(id: string, signal: ProviderAbortSignal) {
    const answer = await this.source.getPayment(id, signal);
    return answer.ok
      ? paymentProviderOk(this.factOf(id))
      : answer.reason === "not_found" && this.authenticatedAbsence
        ? paymentProviderFailure("not_found", { providerCodes: ["reference_absent_authenticated"] })
        : answer;
  }

  webhookFor(id: string): PaymentWebhookInput {
    const body: TestPaymentWebhookBody = {
      ...JSON.parse(this.source.webhookBody(id)),
      status: this.factOf(id).providerStatus,
    };
    return {
      headers: signedTestWebhook(authenticatedBody(body)).headers,
      rawBody: Buffer.from(JSON.stringify(body)),
    };
  }

  invalidatePayment(id: string, signal: ProviderAbortSignal) {
    return this.source.invalidatePayment(id, signal);
  }

  /** TEST ONLY barriers before the refund dispatch gate and after a refund's remote effect; not vendor evidence. */
  beforeRefundGate: (() => Promise<void>) | undefined;
  afterRefundTransport: (() => Promise<void>) | undefined;
  /** Refund transports the dispatch gate actually started. */
  refundTransports = 0;

  /** Like WayForPay: no remote refund without the per-claim dispatch gate (ADR 0062 §5). */
  async refund(
    input: RefundInput,
    signal: ProviderAbortSignal,
    dispatch?: IntegrationTransportGate,
  ): Promise<PaymentProviderResult<{ status: ProviderRefundStatus }>> {
    if (dispatch === undefined)
      return paymentProviderFailure("not_sent", { providerCodes: ["refund_dispatch_required"] });
    await this.beforeRefundGate?.();
    try {
      return await dispatch.start(signal, () => {
        this.refundTransports += 1;
        const issue = async () => {
          const answer = await this.source.refund(input, signal);
          await this.afterRefundTransport?.();
          return answer;
        };
        return { completion: issue() };
      });
    } catch (error) {
      if (error instanceof Error && error.name === "CredentialAdmissionDenied") throw error;
      // As the plugin does: a gate failure is reported uncertain; only the API knows whether its gate started.
      return paymentProviderFailure("unavailable", { providerCodes: ["uncertain_response"] });
    }
  }

  /** TEST ONLY: a paid invoice under the attempt id, as a reference create leaves it (no vendor evidence). */
  seedSucceeded(paymentId: string, amount: CreatePaymentInput["amount"]): void {
    this.source.invoices.push({
      providerPaymentId: paymentId,
      reference: paymentId,
      amount,
      input: {
        paymentId,
        orderNumber: "TEST-0000",
        amount,
        description: "test",
        lines: [],
        returnUrl: "https://shop.test.invalid/return",
        webhookUrl: "https://shop.test.invalid/webhook",
        expiresAt: new Date(0),
      },
      status: "succeeded",
      rawStatusOverride: null,
      failureCode: null,
      card: null,
      modifiedAt: new Date(0),
      refunds: [],
      override: {},
    });
  }

  resetRefunds(): void {
    this.beforeRefundGate = undefined;
    this.afterRefundTransport = undefined;
    this.refundTransports = 0;
  }

  buildCheckoutHandoff(input: CreatePaymentInput, signal: ProviderAbortSignal) {
    return this.source.buildCheckoutHandoff(input, signal);
  }

  async verifyWebhook(input: PaymentWebhookInput, signal: ProviderAbortSignal) {
    let rawBody: Uint8Array;
    try {
      rawBody = authenticatedBody(
        JSON.parse(Buffer.from(input.rawBody).toString("utf8")) as TestPaymentWebhookBody,
      );
    } catch {
      return paymentProviderFailure("rejected", { providerCodes: ["malformed_body"] });
    }
    const answer = await this.source.verifyWebhook({ ...input, rawBody }, signal);
    if (!answer.ok) return answer;
    return paymentProviderOk({
      ...answer.value,
      status: statusOfRaw(answer.value.providerStatus),
      modifiedAt: new Date(0),
      finalAmount: null,
      refunds: [],
    });
  }
}

@Module({ providers: [ReferenceTestPaymentProvider], exports: [ReferenceTestPaymentProvider] })
class ReferenceTestPaymentModule {}

export function referenceTestPaymentProviders(): LoadedPaymentProvider[] {
  return [{ code: STATUS_PRECEDENCE_PROVIDER, module: ReferenceTestPaymentModule }];
}
