import type { DynamicModule, LoggerService, LogLevel } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import {
  DEFAULT_LOCALE,
  DEFAULT_LOCALES,
  DEFAULT_SEARCH_ENGINE_MAX_CONCURRENCY,
  DEFAULT_SEARCH_ENGINE_MAX_QUEUE,
  DEFAULT_TRUST_PROXY,
  type AppEnv,
} from "@fluxkit/config";
import { DrainingExpressAdapter } from "./common/draining-express-adapter.js";
import { AppModule } from "./app.module.js";
import type { AdminAuthenticator } from "./auth/admin-authenticator.js";
import { DEFAULT_ADMIN_AUTH_CONFIG } from "./auth/auth-config.js";
import type { Clock } from "./auth/clock.js";
import { DEFAULT_CART_CONFIG } from "./cart/cart-config.js";
import { DEFAULT_ORDERS_CONFIG } from "./orders/orders-config.js";
import { DISABLED_SCHEDULER_CONFIG } from "./jobs/scheduler-config.js";
import { DEFAULT_CUSTOMER_AUTH_CONFIG } from "./customers/auth/customer-auth-config.js";
import type { ScryptParams } from "./auth/password-hasher.js";
import type { RateLimitOverrides } from "./rate-limit/rate-limiter.js";
import { DEFAULT_PRICING_CONFIG, toPricingConfig } from "./common/pricing-config.js";
import { adminJsonBodyLimitBytes, isAdminContentJsonRequest } from "./common/json-body-limit.js";
import { documentAdminPermissions } from "./auth/admin-permission-docs.js";
import { documentAdminCsrf, documentStoreContract } from "./common/openapi.js";
import {
  DEFAULT_MEDIA_TUNING,
  DISABLED_MEDIA_CONFIG,
  type MediaConfig,
  type MediaTuning,
} from "./media/media-config.js";
import { assertFeatureMigrationsAppliedTo } from "./features/feature-migrations-check.js";
import {
  DEFAULT_FEATURES_DIR,
  loadFeatures,
  type LoadedFeature,
} from "./features/feature-loader.js";
import { DEFAULT_EMAIL_DELIVERY_TUNING, type EmailDeliveryTuning } from "./email/outbox/index.js";
import {
  DEFAULT_EMAIL_PROVIDERS_DIR,
  loadEmailProvider,
  type LoadedEmailProvider,
} from "./email/registry/index.js";
import {
  EMAIL_WEBHOOK_PATH,
  emailWebhookRawBody,
} from "./email/webhooks/email-webhook-raw-body.js";
import { emailWebhookBodyErrorHandler } from "./email/webhooks/email-webhook-exception.filter.js";
import type { IntegrationsConfig } from "./integrations/integrations.config.js";
import { DEFAULT_PAYMENTS_CONFIG } from "./payments/payments-config.js";
import type { SearchTuning } from "./search/search-config.js";
import {
  PAYMENT_WEBHOOK_PATH,
  paymentWebhookRawBody,
} from "./payments/webhook/webhook-raw-body.js";
import {
  DEFAULT_PAYMENT_PROVIDERS_DIR,
  loadPaymentProviders,
  type LoadedPaymentProvider,
} from "./payments/registry/index.js";
import {
  DEFAULT_SHIPPING_PROVIDERS_DIR,
  loadShippingProviders,
  type LoadedShippingProvider,
  type ShipmentCallTimeouts,
} from "./shipping/registry/index.js";

export type CreateAppEnv = Pick<AppEnv, "databaseUrl" | "enabledFeatures" | "featuresDir"> &
  Partial<
    Pick<
      AppEnv,
      | "defaultLocale"
      | "emailProvider"
      | "emailProviderDelegated"
      | "paymentDelegated"
      | "shippingDelegated"
      | "emailFallbackProviders"
      | "emailUsageLimits"
      | "emailFrom"
      | "emailReplyTo"
      | "storefrontPublicUrl"
      | "enabledShippingProviders"
      | "enabledPaymentProviders"
      | "locales"
      | "adminCookieSecure"
      | "adminSessionIdleMinutes"
      | "adminSessionMaxHours"
      | "storeCookieSecure"
      | "customerSessionIdleMinutes"
      | "customerSessionMaxHours"
      | "cartTtlDays"
      | "orderPaymentTtlMinutes"
      | "orderCodDispatchTtlHours"
      | "cashOnDelivery"
      | "orderGuestAccessDays"
      | "orderContactRetentionDays"
      | "orderTokenSecret"
      | "secretsKeyRing"
      | "rateLimitStore"
      | "redisUrl"
      | "maxOpenOrders"
      | "trustProxy"
      | "schedulerEnabled"
      | "schedulerIntervalSeconds"
      | "shopCurrency"
      | "pricesIncludeTax"
      | "lowStockThreshold"
      | "mediaStorageDriver"
      | "mediaDir"
      | "mediaPublicBaseUrl"
      | "mediaMaxBytes"
      | "mediaMaxPixels"
      | "search"
    >
  >;

export interface CreateAppOptions {
  /** Tests only: compose the real application with Nest TestingModule provider overrides. */
  composeTestApp?: (
    root: DynamicModule,
    adapter: DrainingExpressAdapter,
    logger: LogLevel[] | LoggerService,
  ) => Promise<NestExpressApplication>;
  /** Tests only. Without it admin requests are authenticated by the session cookie (`SessionAdminAuthenticator`). */
  adminAuthenticator?: AdminAuthenticator;
  /** Tests only: other numbers for the named rate limits. */
  rateLimits?: RateLimitOverrides;
  /** Tests only: isolated Redis counter namespace. */
  rateLimitKeyPrefix?: string;
  /** Tests only: a controlled clock for session expiry. */
  clock?: Clock;
  /** Tests only: cheap scrypt parameters. */
  scrypt?: ScryptParams;
  /** Tests only: extra modules loaded as if they were enabled features (for example a probe controller). */
  extraFeatures?: LoadedFeature[];
  /** Tests only: shipping provider modules mounted as if they were enabled (no package on disk is read for them). */
  extraShippingProviders?: LoadedShippingProvider[];
  /** Tests only: payment provider modules mounted as if they were enabled (no package on disk is read for them). */
  extraPaymentProviders?: LoadedPaymentProvider[];
  /** Tests only: a shorter time limit of one payment provider call (production: 10 s, ADR 0032 decision 3). */
  paymentCallTimeoutMs?: number;
  /** Tests only: where provider packages are looked up for the payment providers (default `<repo>/packages/providers`). */
  paymentProvidersDir?: string;
  /** Tests only: email provider modules mounted as if one was configured (no package on disk is read for them). */
  extraEmailProviders?: LoadedEmailProvider[];
  /** Tests only: where provider packages are looked up for the email provider (default `<repo>/packages/providers`). */
  emailProvidersDir?: string;
  /** Tests only: a shorter send timeout, another pacing (default `DEFAULT_EMAIL_DELIVERY_TUNING`). */
  emailDeliveryTuning?: Partial<EmailDeliveryTuning>;
  /** Tests only: shorter limits for the shipment provider calls (production uses the core waybill limit). */
  shipmentCallTimeouts?: Partial<ShipmentCallTimeouts>;
  /** Tests only: where provider packages are looked up (default `<repo>/packages/providers`). */
  shippingProvidersDir?: string;
  /** Tests only: where the integration store looks for installed provider packages (default `<repo>/packages/providers`). */
  integrationProvidersDir?: string;
  /** Tests only: the environment the integration store checks for overrides and `NODE_ENV` (default: the process's). */
  integrationEnvironment?: Readonly<Record<string, string | undefined>>;
  /** Default true. `pnpm jobs:run-once` passes false: it changes nothing but the data its jobs handle. */
  cleanExpiredSessionsOnBootstrap?: boolean;
  /** Default `["error", "warn", "log"]`. The command line passes `["error", "warn"]` and prints its own report. */
  logLevels?: LogLevel[];
  /** Replaces `logLevels`: `pnpm jobs:run-once` passes a `StderrConsoleLogger` so its stdout carries only its report. */
  logger?: LoggerService;
  /** Tests only: other processing slots, waits and budgets of the media upload (ADR 0028 decision 3). */
  mediaTuning?: Partial<MediaTuning>;
  /** Tests only: shorter engine timeouts of catalog search. */
  searchTuning?: Partial<SearchTuning>;
}

/**
 * The media configuration of an environment. A caller without `MEDIA_STORAGE_DRIVER` (tests, the OpenAPI export, the
 * commands) gets uploads switched off and needs no directory; the API passes the values of `loadEnv`.
 */
export function mediaConfigOf(env: CreateAppEnv, tuning: Partial<MediaTuning> = {}): MediaConfig {
  if (env.mediaStorageDriver === undefined) {
    return DISABLED_MEDIA_CONFIG;
  }
  return {
    driver: env.mediaStorageDriver,
    directory: env.mediaDir,
    publicBaseUrl: env.mediaPublicBaseUrl,
    maxBytes: env.mediaMaxBytes ?? DISABLED_MEDIA_CONFIG.maxBytes,
    maxPixels: env.mediaMaxPixels ?? DISABLED_MEDIA_CONFIG.maxPixels,
    tuning: { ...DEFAULT_MEDIA_TUNING, ...tuning },
  };
}

function integrationsConfigOf(env: CreateAppEnv, options: CreateAppOptions): IntegrationsConfig {
  const environment = options.integrationEnvironment ?? process.env;
  return {
    keyRing: env.secretsKeyRing ?? null,
    providersDir: options.integrationProvidersDir ?? DEFAULT_SHIPPING_PROVIDERS_DIR,
    isProduction: (environment["NODE_ENV"] ?? "").trim().toLowerCase() === "production",
    environment,
    emailRouteDelegated: env.emailProviderDelegated ?? false,
    emailFromAddress: env.emailFrom?.address ?? null,
    paymentDelegated: env.paymentDelegated ?? false,
    shippingDelegated: env.shippingDelegated ?? false,
    orderPaymentTtlMinutes: env.orderPaymentTtlMinutes ?? DEFAULT_ORDERS_CONFIG.paymentTtlMinutes,
    shopCurrency: env.shopCurrency ?? DEFAULT_PRICING_CONFIG.shopCurrency,
    storefrontPublicUrl: env.storefrontPublicUrl ?? null,
  };
}

export async function createApp(
  env: CreateAppEnv,
  options: CreateAppOptions = {},
): Promise<NestExpressApplication> {
  const features = await loadFeatures({
    enabled: env.enabledFeatures,
    featuresDir: env.featuresDir ?? DEFAULT_FEATURES_DIR,
  });
  // The API refuses to start while an enabled feature has unapplied migrations (ADR 0049).
  await assertFeatureMigrationsAppliedTo(env.databaseUrl, features);
  const shippingProviders = await loadShippingProviders({
    enabled: env.enabledShippingProviders ?? [],
    providersDir: options.shippingProvidersDir ?? DEFAULT_SHIPPING_PROVIDERS_DIR,
  });
  const paymentProviders = await loadPaymentProviders({
    enabled: env.enabledPaymentProviders ?? [],
    providersDir: options.paymentProvidersDir ?? DEFAULT_PAYMENT_PROVIDERS_DIR,
  });
  const emailDelegated = env.emailProviderDelegated ?? false;
  const emailProviders = emailDelegated
    ? []
    : await loadEmailProvider({
        provider: env.emailProvider ?? "none",
        fallbacks: env.emailFallbackProviders ?? [],
        providersDir: options.emailProvidersDir ?? DEFAULT_EMAIL_PROVIDERS_DIR,
      });
  const compose =
    options.composeTestApp ??
    ((root, adapter, logger) =>
      NestFactory.create<NestExpressApplication>(root, adapter, { logger }));
  const app = await compose(
    AppModule.register({
      databaseUrl: env.databaseUrl,
      features,
      extraFeatures: options.extraFeatures,
      shippingProviders: [...shippingProviders, ...(options.extraShippingProviders ?? [])],
      paymentProviders: [...paymentProviders, ...(options.extraPaymentProviders ?? [])],
      paymentDelegated: env.paymentDelegated ?? false,
      shippingDelegated: env.shippingDelegated ?? false,
      payments: {
        storefrontPublicUrl: env.storefrontPublicUrl ?? null,
        providerTimeoutMs:
          options.paymentCallTimeoutMs ?? DEFAULT_PAYMENTS_CONFIG.providerTimeoutMs,
        cashOnDelivery: env.cashOnDelivery ?? DEFAULT_PAYMENTS_CONFIG.cashOnDelivery,
      },
      emailProviders: [...emailProviders, ...(options.extraEmailProviders ?? [])],
      emailRouteDelegated: emailDelegated,
      emailDelivery: {
        from: env.emailFrom ?? null,
        usageLimits: env.emailUsageLimits ?? {},
        replyTo: env.emailReplyTo ?? null,
        storefrontPublicUrl: env.storefrontPublicUrl ?? null,
        tokenSecret: env.orderTokenSecret ?? null,
        tuning: { ...DEFAULT_EMAIL_DELIVERY_TUNING, ...options.emailDeliveryTuning },
      },
      locale: {
        defaultLocale: env.defaultLocale ?? DEFAULT_LOCALE,
        locales: env.locales ?? DEFAULT_LOCALES,
      },
      pricing: toPricingConfig({
        shopCurrency: env.shopCurrency ?? DEFAULT_PRICING_CONFIG.shopCurrency,
        pricesIncludeTax: env.pricesIncludeTax ?? DEFAULT_PRICING_CONFIG.pricesIncludeTax,
        lowStockThreshold: env.lowStockThreshold ?? DEFAULT_PRICING_CONFIG.lowStockThreshold,
      }),
      adminAuth: {
        cookieSecure: env.adminCookieSecure ?? DEFAULT_ADMIN_AUTH_CONFIG.cookieSecure,
        idleMinutes: env.adminSessionIdleMinutes ?? DEFAULT_ADMIN_AUTH_CONFIG.idleMinutes,
        maxHours: env.adminSessionMaxHours ?? DEFAULT_ADMIN_AUTH_CONFIG.maxHours,
      },
      customerAuth: {
        cookieSecure: env.storeCookieSecure ?? DEFAULT_CUSTOMER_AUTH_CONFIG.cookieSecure,
        idleMinutes: env.customerSessionIdleMinutes ?? DEFAULT_CUSTOMER_AUTH_CONFIG.idleMinutes,
        maxHours: env.customerSessionMaxHours ?? DEFAULT_CUSTOMER_AUTH_CONFIG.maxHours,
      },
      cart: { ttlDays: env.cartTtlDays ?? DEFAULT_CART_CONFIG.ttlDays },
      privacy: {
        tokenSecret: env.orderTokenSecret ?? null,
        orderContactRetentionDays: env.orderContactRetentionDays ?? null,
      },
      orders: {
        paymentTtlMinutes: env.orderPaymentTtlMinutes ?? DEFAULT_ORDERS_CONFIG.paymentTtlMinutes,
        codDispatchTtlHours:
          env.orderCodDispatchTtlHours ?? DEFAULT_ORDERS_CONFIG.codDispatchTtlHours,
        guestAccessDays: env.orderGuestAccessDays ?? DEFAULT_ORDERS_CONFIG.guestAccessDays,
        maxOpenOrders: env.maxOpenOrders ?? DEFAULT_ORDERS_CONFIG.maxOpenOrders,
        tokenSecret: env.orderTokenSecret,
      },
      // An environment-less caller (tests, the OpenAPI export) gets no timer; the API passes `SCHEDULER_ENABLED`.
      scheduler: {
        enabled: env.schedulerEnabled ?? DISABLED_SCHEDULER_CONFIG.enabled,
        intervalSeconds: env.schedulerIntervalSeconds ?? DISABLED_SCHEDULER_CONFIG.intervalSeconds,
      },
      media: mediaConfigOf(env, options.mediaTuning),
      search: env.search,
      searchTuning: options.searchTuning,
      rateLimits: options.rateLimits,
      rateLimitStore: {
        store: env.rateLimitStore ?? "memory",
        ...(options.rateLimitKeyPrefix === undefined ? {} : { prefix: options.rateLimitKeyPrefix }),
        redisUrl: env.redisUrl,
        databaseUrl: env.databaseUrl,
        secret: env.orderTokenSecret,
      },
      integrations: integrationsConfigOf(env, options),
      shipmentCallTimeouts: options.shipmentCallTimeouts,
      adminAuthenticator: options.adminAuthenticator,
      clock: options.clock,
      scrypt: options.scrypt,
      cleanExpiredSessionsOnBootstrap: options.cleanExpiredSessionsOnBootstrap,
    }),
    new DrainingExpressAdapter(),
    options.logger ?? options.logLevels ?? ["error", "warn", "log"],
  );
  // The payment webhook keeps its exact body bytes (ADR 0032 decision 12): mounted before Nest registers its JSON parser
  // at init, on this path only, so no other route's raw body is kept and the signature is checked over what arrived.
  app.use(PAYMENT_WEBHOOK_PATH, paymentWebhookRawBody());
  app.use(EMAIL_WEBHOOK_PATH, emailWebhookRawBody());
  // JSON parsers, after the webhook reader (common/json-body-limit.ts): a larger limit for the admin content area, then
  // Express's default for everything else. Registering a JSON parser here makes Nest skip its own at init, so the second
  // line restores exactly that default; the urlencoded parser Nest still adds.
  app.useBodyParser("json", {
    limit: adminJsonBodyLimitBytes((env.locales ?? DEFAULT_LOCALES).length),
    type: isAdminContentJsonRequest,
  });
  app.useBodyParser("json");
  app.use(EMAIL_WEBHOOK_PATH, emailWebhookBodyErrorHandler);
  // The one place Express is configured, so the API, the specs and the OpenAPI export all see the same `request.ip`.
  // 0 (the default) trusts no proxy: the client is the socket address and `X-Forwarded-For` is ignored.
  app.set("trust proxy", env.trustProxy ?? DEFAULT_TRUST_PROXY);
  app.disable("x-powered-by");
  app.enableShutdownHooks();
  return app;
}

/**
 * The search setting of the OpenAPI document (export and freshness spec): search ON, so the public search routes are
 * documented. Nothing connects to the engine at startup, so the address and the key are never used.
 */
export const OPENAPI_SEARCH_ENV = Object.freeze({
  enabled: true,
  meiliUrl: "http://127.0.0.1:1",
  meiliApiKey: "openapi-export-unused-key",
  indexPrefix: "fluxkit_",
  engineMaxConcurrency: DEFAULT_SEARCH_ENGINE_MAX_CONCURRENCY,
  engineMaxQueue: DEFAULT_SEARCH_ENGINE_MAX_QUEUE,
} as const);

export function buildOpenApiDocument(app: NestExpressApplication): OpenAPIObject {
  const config = new DocumentBuilder().setTitle("Fluxkit API").setVersion("0.0.0").build();
  const document = documentStoreContract(SwaggerModule.createDocument(app, config));
  documentAdminCsrf(document);
  return documentAdminPermissions(app, document);
}
