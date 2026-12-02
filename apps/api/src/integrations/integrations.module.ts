import { STUB_ONLY_COD_SHIPPING_PROVIDERS } from "@fluxkit/config";
import {
  CodCarrierPolicy,
  STUB_ONLY_COD_CARRIER_CODES,
} from "../shipping/registry/cod-carrier-policy.js";
import { ShippingActivationService } from "./shipping-activation.service.js";
import { ShippingProviders } from "../shipping/registry/shipping-providers.js";
import { PaymentProviders } from "../payments/registry/payment-providers.js";
import { PaymentActivationService } from "./payment-activation.service.js";
import { MerchantBaselineCipher } from "./merchant-baseline-cipher.js";
import { PaymentMerchantEnrollment } from "./payment-merchant-enrollment.js";
import { Module, type DynamicModule } from "@nestjs/common";
import { MANAGED_EMAIL_SOURCE } from "../email/registry/email-provider-registry.js";
import { CodBankProfileService } from "./cod-bank-profile.service.js";
import { CandidateBundleWriter } from "./candidate-bundle-writer.js";
import { InstalledIntegrations } from "./installed-integrations.js";
import { IntegrationAlerts } from "./integration-alerts.service.js";
import { IntegrationCheckService } from "./integration-check.service.js";
import { INTEGRATIONS_CONFIG, type IntegrationsConfig } from "./integrations.config.js";
import { IntegrationRuntime } from "./integration-runtime.js";
import { IntegrationsController } from "./integrations.controller.js";
import { IntegrationsRepository } from "./integrations.repository.js";
import { IntegrationsService } from "./integrations.service.js";
import { SecretCipher } from "./secret-cipher.js";

/**
 * Managed integration credentials (ADR 0058): the encrypted store and its owner-only admin API. Core, no feature flag:
 * without `SECRETS_ENCRYPTION_KEY` the routes answer and report `storage: "disabled"`, and credentials cannot be saved. COD bank profiles use a separate store. Uses
 * the global auth, audit and rate-limit modules; imports no provider package statically.
 */
@Module({})
export class IntegrationsModule {
  static register(config: IntegrationsConfig): DynamicModule {
    return {
      module: IntegrationsModule,
      global: true,
      controllers: [IntegrationsController],
      providers: [
        { provide: INTEGRATIONS_CONFIG, useValue: config },
        { provide: SecretCipher, useFactory: () => new SecretCipher(config.keyRing) },
        InstalledIntegrations,
        IntegrationsRepository,
        IntegrationRuntime,
        PaymentProviders,
        ShippingProviders,
        CodCarrierPolicy,
        { provide: STUB_ONLY_COD_CARRIER_CODES, useValue: STUB_ONLY_COD_SHIPPING_PROVIDERS },
        MerchantBaselineCipher,
        PaymentMerchantEnrollment,
        PaymentActivationService,
        ShippingActivationService,
        { provide: MANAGED_EMAIL_SOURCE, useExisting: IntegrationRuntime },
        IntegrationsService,
        IntegrationCheckService,
        CodBankProfileService,
        IntegrationAlerts,
        CandidateBundleWriter,
      ],
      exports: [
        IntegrationRuntime,
        MANAGED_EMAIL_SOURCE,
        PaymentProviders,
        ShippingProviders,
        CodCarrierPolicy,
        IntegrationsRepository,
        InstalledIntegrations,
        SecretCipher,
      ],
    };
  }
}
