import { Injectable, Module, SetMetadata } from "@nestjs/common";
import {
  PAYMENT_PROVIDER_METADATA,
  paymentProviderMetadata,
  paymentProviderOk,
  paymentProviderFailure,
  type CreatePaymentInput,
  type ProviderAbortSignal,
  type ProviderPaymentFact,
  type PaymentWebhookInput,
  type PaymentProviderPort,
} from "@fluxkit/core";
import {
  TestPaymentProvider,
  signedTestWebhook,
  type TestPaymentWebhookBody,
} from "../../test/test-payment-provider.js";
import type { LoadedPaymentProvider } from "../registry/index.js";

const RAW_STATUS = {
  created: "Pending",
  processing: "InProcessing",
  authorized: "WaitingAuthComplete",
  succeeded: "Approved",
  failed: "Declined",
  expired: "Expired",
  reversed: "Voided",
} as const;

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
@SetMetadata(PAYMENT_PROVIDER_METADATA, paymentProviderMetadata("wayforpay"))
export class ReferenceTestPaymentProvider implements PaymentProviderPort {
  readonly source = new TestPaymentProvider();
  readonly code = "wayforpay";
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
    const original = this.source.factOf(id);
    return {
      ...original,
      providerStatus:
        this.source.invoice(id).rawStatusOverride ?? RAW_STATUS[this.source.invoice(id).status],
      status:
        original.status === "created"
          ? "processing"
          : original.status === "reversed"
            ? null
            : original.status,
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

  refund(...args: Parameters<PaymentProviderPort["refund"]>) {
    return this.source.refund(args[0], args[1]);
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
    const raw = answer.value.providerStatus;
    const status = Object.entries(RAW_STATUS).find(([, value]) => value === raw)?.[0];
    return paymentProviderOk({
      ...answer.value,
      status:
        raw === "Voided"
          ? null
          : raw === "Pending"
            ? "processing"
            : ((status as ProviderPaymentFact["status"] | undefined) ?? null),
      modifiedAt: new Date(0),
      finalAmount: null,
      refunds: [],
    });
  }
}

@Module({ providers: [ReferenceTestPaymentProvider], exports: [ReferenceTestPaymentProvider] })
class ReferenceTestPaymentModule {}

export function referenceTestPaymentProviders(): LoadedPaymentProvider[] {
  return [{ code: "wayforpay", module: ReferenceTestPaymentModule }];
}
