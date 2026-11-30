import { createHmac } from "node:crypto";
import { Injectable, Module, SetMetadata } from "@nestjs/common";
import {
  PAYMENT_PROVIDER_METADATA,
  paymentProviderMetadata,
  paymentProviderOk,
  type PaymentWebhookAcknowledgement,
  type PaymentProviderResult,
  type ProviderPaymentFact,
  type ProviderAbortSignal,
  type PaymentWebhookInput,
} from "@fluxkit/core";
import { TestPaymentProvider } from "./test-payment-provider.js";
import type { LoadedPaymentProvider } from "../payments/registry/index.js";

/** TEST ONLY: independent acknowledgement fixture; the legacy test provider and provider packages stay unchanged. */
@Injectable()
@SetMetadata(PAYMENT_PROVIDER_METADATA, paymentProviderMetadata("fake"))
export class AcknowledgingTestPaymentProvider extends TestPaymentProvider {
  readonly signingKey = "synthetic-ack-key-for-controller-specs";
  signAcknowledgement(fact: ProviderPaymentFact, now: number): PaymentWebhookAcknowledgement {
    return {
      reference: fact.reference,
      time: now,
      status: "accept",
      signature: createHmac("sha256", this.signingKey)
        .update(`${fact.reference};accept;${String(now)}`)
        .digest("hex"),
    };
  }
  readonly acknowledgements: { fact: ProviderPaymentFact; now: number }[] = [];
  acknowledgementResult: (
    fact: ProviderPaymentFact,
    now: number,
  ) => Promise<PaymentProviderResult<PaymentWebhookAcknowledgement>> = (fact, now) =>
    Promise.resolve(paymentProviderOk(this.signAcknowledgement(fact, now)));
  afterVerification: (() => void) | undefined;
  beforeAcknowledgement: (() => Promise<void>) | undefined;

  override async verifyWebhook(input: PaymentWebhookInput, signal: ProviderAbortSignal) {
    const result = await super.verifyWebhook(input, signal);
    if (result.ok) this.afterVerification?.();
    return result;
  }

  async webhookAcknowledgement(
    fact: ProviderPaymentFact,
    now: number,
  ): Promise<PaymentProviderResult<PaymentWebhookAcknowledgement>> {
    this.acknowledgements.push({ fact, now });
    await this.beforeAcknowledgement?.();
    return this.acknowledgementResult(fact, now);
  }
}

@Module({
  providers: [AcknowledgingTestPaymentProvider],
  exports: [AcknowledgingTestPaymentProvider],
})
class AcknowledgingTestPaymentModule {}

export function acknowledgingTestPaymentProviders(): LoadedPaymentProvider[] {
  return [{ code: "fake", module: AcknowledgingTestPaymentModule }];
}
