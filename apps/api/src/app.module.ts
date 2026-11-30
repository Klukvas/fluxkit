import { Module, type DynamicModule } from "@nestjs/common";
import type { AdminAuthenticator } from "./auth/admin-authenticator.js";
import { DEFAULT_ADMIN_AUTH_CONFIG, type AdminAuthConfig } from "./auth/auth-config.js";
import { AdminConfigModule } from "./admin-config/admin-config.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { BannersModule } from "./banners/banners.module.js";
import type { Clock } from "./auth/clock.js";
import type { ScryptParams } from "./auth/password-hasher.js";
import { CartModule } from "./cart/cart.module.js";
import { DEFAULT_CART_CONFIG, type CartConfig } from "./cart/cart-config.js";
import { CatalogModule } from "./catalog/catalog.module.js";
import { CustomerAuthModule } from "./customers/auth/customer-auth.module.js";
import {
  DEFAULT_CUSTOMER_AUTH_CONFIG,
  type CustomerAuthConfig,
} from "./customers/auth/customer-auth-config.js";
import { CustomersModule } from "./customers/customers.module.js";
import { CommonModule } from "./common/common.module.js";
import type { LocaleConfig } from "./common/locale.js";
import { DEFAULT_PRICING_CONFIG, type PricingConfig } from "./common/pricing-config.js";
import { DatabaseModule } from "./database/database.module.js";
import type { LoadedFeature } from "./features/feature-loader.js";
import { FeaturesModule } from "./features/features.module.js";
import { EmailSuppressionModule } from "./email/suppression/email-suppression.module.js";
import { EmailAdminModule } from "./email/admin/index.js";
import { EmailHandlersModule } from "./email/handlers/index.js";
import {
  DEFAULT_EMAIL_DELIVERY_TUNING,
  EmailOutboxModule,
  type EmailDeliveryConfig,
} from "./email/outbox/index.js";
import { EmailRegistryModule, type LoadedEmailProvider } from "./email/registry/index.js";
import { HealthModule } from "./health/health.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { JobsModule } from "./jobs/jobs.module.js";
import { DISABLED_MEDIA_CONFIG, type MediaConfig } from "./media/media-config.js";
import { MediaModule } from "./media/media.module.js";
import { DISABLED_SCHEDULER_CONFIG, type SchedulerConfig } from "./jobs/scheduler-config.js";
import { DEFAULT_ORDERS_CONFIG, type OrdersConfig } from "./orders/orders-config.js";
import { OrdersModule } from "./orders/orders.module.js";
import { PaymentRegistryModule, type LoadedPaymentProvider } from "./payments/registry/index.js";
import { PricingModule } from "./pricing/pricing.module.js";
import { DEFAULT_PAYMENTS_CONFIG, type PaymentsConfig } from "./payments/payments-config.js";
import { PaymentsModule } from "./payments/payments.module.js";
import {
  DISABLED_INTEGRATIONS_CONFIG,
  type IntegrationsConfig,
} from "./integrations/integrations.config.js";
import { IntegrationsModule } from "./integrations/integrations.module.js";
import { AdminAuditModule } from "./privacy/audit/admin-audit.module.js";
import type { PrivacyConfig } from "./privacy/privacy-config.js";
import { PrivacyModule } from "./privacy/privacy.module.js";
import { RateLimitModule, type RateLimitStoreConfig } from "./rate-limit/rate-limit.module.js";
import type { RateLimitOverrides } from "./rate-limit/rate-limiter.js";
import { ShippingAdminModule } from "./shipping/admin/shipping-admin.module.js";
import {
  DEFAULT_SHIPMENT_CALL_TIMEOUTS,
  ShippingRegistryModule,
  type LoadedShippingProvider,
  type ShipmentCallTimeouts,
} from "./shipping/registry/index.js";
import { ShipmentsModule } from "./shipping/shipments/shipments.module.js";
import type { SearchEnv } from "@fluxkit/config";
import { searchConfigOf, type SearchTuning } from "./search/search-config.js";
import { SearchModule } from "./search/search.module.js";

export interface AppModuleOptions {
  databaseUrl: string;
  /** The features loaded from `FEATURES_ENABLED` (their names are `features` of the config routes). */
  features: LoadedFeature[];
  /** Tests only: extra modules mounted like features (probe controllers); not named in `features`, never migration-checked. */
  extraFeatures?: LoadedFeature[];
  /** The enabled shipping provider packages (`SHIPPING_PROVIDERS_ENABLED`); defaults to none. */
  shippingProviders?: LoadedShippingProvider[];
  /** The enabled payment provider packages (`PAYMENT_PROVIDERS_ENABLED`); defaults to none (no online payment). */
  paymentProviders?: LoadedPaymentProvider[];
  paymentDelegated?: boolean;
  shippingDelegated?: boolean;
  /** `STOREFRONT_PUBLIC_URL` for the payment URLs and the provider call timeout; defaults to none (no online payment URLs). */
  payments?: PaymentsConfig;
  /** The loaded email provider package (`EMAIL_PROVIDER`): zero or one; defaults to none (`EMAIL_PROVIDER=none`). */
  emailProviders?: LoadedEmailProvider[];
  /** `EMAIL_PROVIDER` is absent: boot loads no package and an activated stored credential may send. */
  emailRouteDelegated?: boolean;
  /** `EMAIL_FROM`, `EMAIL_REPLY_TO`, `STOREFRONT_PUBLIC_URL` and the sender tuning; defaults to none of them (no provider). */
  emailDelivery?: EmailDeliveryConfig;
  locale: LocaleConfig;
  /** Defaults to the defaults of `docs/contracts/config.md` (UAH, prices include tax, threshold 5). */
  pricing?: PricingConfig;
  /** Defaults to the secure defaults of `docs/contracts/config.md` (the seed command builds the module without them). */
  adminAuth?: AdminAuthConfig;
  /** Defaults to the secure defaults of `docs/contracts/config.md`. */
  customerAuth?: CustomerAuthConfig;
  /** Defaults to the defaults of `docs/contracts/config.md` (30 days). */
  cart?: CartConfig;
  /** Defaults to the defaults of `docs/contracts/config.md` (30 minutes to pay, 90 days of guest access). */
  orders?: OrdersConfig;
  /** `ORDER_TOKEN_SECRET` for the HMAC of a privacy request's email; defaults to none (requests cannot be recorded). */
  privacy?: PrivacyConfig;
  /** Defaults to OFF (a caller without an environment must not start a timer); the API process passes `SCHEDULER_ENABLED`. */
  scheduler?: SchedulerConfig;
  /** Defaults to uploads switched off (a caller without an environment needs no media directory); the API passes `MEDIA_*`. */
  media?: MediaConfig;
  /** Catalog search (`SEARCH_ENABLED`, `MEILI_*` as `loadEnv` reads them); defaults to off (no client, no routes, no queue writes). */
  search?: SearchEnv;
  /** Tests only: shorter engine timeouts of catalog search. */
  searchTuning?: Partial<SearchTuning>;
  /** Tests only: shorter limits for the shipment provider calls (default `DEFAULT_SHIPMENT_CALL_TIMEOUTS`). */
  shipmentCallTimeouts?: Partial<ShipmentCallTimeouts>;
  /** Tests only: other numbers for the named rate limits (a concurrency spec places many orders from one address). */
  rateLimits?: RateLimitOverrides;
  rateLimitStore?: RateLimitStoreConfig;
  /** Stored provider credentials; an environment-less caller gets the store switched off and no provider offered. */
  integrations?: IntegrationsConfig;
  /** Tests only: replaces the session-based authenticator. */
  adminAuthenticator?: AdminAuthenticator;
  /** Tests only: a controlled clock for session expiry. */
  clock?: Clock;
  /** Tests only: cheap scrypt parameters. */
  scrypt?: ScryptParams;
  /** Default true. Command-line tools pass false so they change nothing but their own target. */
  cleanExpiredSessionsOnBootstrap?: boolean;
}

/** A caller without an environment (tests, the OpenAPI export, the commands) and no provider: nothing to send from. */
const DISABLED_EMAIL_DELIVERY: EmailDeliveryConfig = Object.freeze({
  from: null,
  replyTo: null,
  storefrontPublicUrl: null,
  tokenSecret: null,
  tuning: DEFAULT_EMAIL_DELIVERY_TUNING,
});

@Module({})
export class AppModule {
  static register(options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        CommonModule.register(options.locale, options.pricing ?? DEFAULT_PRICING_CONFIG),
        DatabaseModule.forRoot(options.databaseUrl),
        FeaturesModule.register(options.features),
        AuthModule.register({
          config: options.adminAuth ?? DEFAULT_ADMIN_AUTH_CONFIG,
          authenticator: options.adminAuthenticator,
          clock: options.clock,
          scrypt: options.scrypt,
          cleanExpiredSessionsOnBootstrap: options.cleanExpiredSessionsOnBootstrap,
        }),
        RateLimitModule.register(options.rateLimits, options.rateLimitStore),
        SearchModule.register(searchConfigOf(options.search, options.searchTuning)),
        AdminAuditModule,
        CustomerAuthModule.register({
          config: options.customerAuth ?? DEFAULT_CUSTOMER_AUTH_CONFIG,
        }),
        HealthModule,
        MediaModule.register(options.media ?? DISABLED_MEDIA_CONFIG),
        AdminConfigModule,
        CustomersModule,
        CatalogModule,
        BannersModule,
        InventoryModule,
        PricingModule,
        CartModule.register({ config: options.cart ?? DEFAULT_CART_CONFIG }),
        OrdersModule.register({ config: options.orders ?? DEFAULT_ORDERS_CONFIG }),
        JobsModule.register({
          config: options.scheduler ?? DISABLED_SCHEDULER_CONFIG,
          databaseUrl: options.databaseUrl,
        }),
        ShippingRegistryModule.register(options.shippingProviders ?? [], {
          ...DEFAULT_SHIPMENT_CALL_TIMEOUTS,
          ...options.shipmentCallTimeouts,
        }),
        ShippingAdminModule,
        ShipmentsModule,
        PaymentRegistryModule.register(options.paymentProviders ?? []),
        PaymentsModule.register(options.payments ?? DEFAULT_PAYMENTS_CONFIG),
        EmailRegistryModule.register(
          options.emailProviders ?? [],
          options.emailRouteDelegated ?? false,
        ),
        EmailSuppressionModule,
        EmailOutboxModule.register(
          options.emailDelivery ?? DISABLED_EMAIL_DELIVERY,
          (options.emailProviders ?? []).length > 0,
        ),
        EmailHandlersModule,
        EmailAdminModule,
        IntegrationsModule.register({
          ...(options.integrations ?? DISABLED_INTEGRATIONS_CONFIG),
          shippingDelegated:
            options.shippingDelegated ?? options.integrations?.shippingDelegated ?? false,
          paymentDelegated:
            options.paymentDelegated ?? options.integrations?.paymentDelegated ?? false,
        }),
        PrivacyModule.register(
          options.privacy ?? { tokenSecret: null, orderContactRetentionDays: null },
        ),
        ...[...options.features, ...(options.extraFeatures ?? [])].map((feature) => feature.module),
      ],
    };
  }
}
