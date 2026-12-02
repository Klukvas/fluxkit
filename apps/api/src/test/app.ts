import { Test } from "@nestjs/testing";
import { STUB_ONLY_COD_CARRIER_CODES } from "../shipping/registry/cod-carrier-policy.js";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { SearchEnv, SecretsKeyRing } from "@fluxkit/config";
import type { AdminRole } from "@fluxkit/core";
import { createApp } from "../app.factory.js";
import type { AdminAuthenticator } from "../auth/admin-authenticator.js";
import type { Clock } from "../auth/clock.js";
import type { LoadedFeature } from "../features/feature-loader.js";
import type { EmailDeliveryTuning } from "../email/outbox/index.js";
import type { LoadedEmailProvider } from "../email/registry/index.js";
import type { LoadedPaymentProvider } from "../payments/registry/index.js";
import type { LoadedShippingProvider, ShipmentCallTimeouts } from "../shipping/registry/index.js";
import type { MediaTuning } from "../media/media-config.js";
import type { SearchTuning } from "../search/search-config.js";
import type { RateLimitOverrides } from "../rate-limit/rate-limiter.js";
import { AllowAllAdminAuthenticator } from "./allow-all-admin-authenticator.js";
import { requireEnv } from "./env.js";

export interface RunningApp {
  app: NestExpressApplication;
  baseUrl: string;
}

/** Cheap scrypt parameters: the suite hashes many passwords. The default ones are exercised in password-hasher.spec. */
export const TEST_SCRYPT_PARAMS = { N: 16, r: 8, p: 1 } as const;

/** A throwaway order token secret for specs (32 characters or more, as `ORDER_TOKEN_SECRET` requires). */
export const TEST_ORDER_TOKEN_SECRET = "test-order-token-secret-0123456789-abcdef";

/** The open-order limit of specs that do not test it: out of reach, so they can place as many orders as they like. */
export const TEST_MAX_OPEN_ORDERS = 1_000_000;

/** The sender of every spec's mail (a reserved example domain). */
export const TEST_EMAIL_FROM = Object.freeze({
  address: "shop@example.com",
  displayName: "Fluxkit Test Shop",
});

/** The link origin of every spec's mail. */
export const TEST_STOREFRONT_PUBLIC_URL = "https://shop.example.com";

export interface StartAppOptions {
  /** Only Nest test composition can replace the fixed carrier gate. */
  stubOnlyCodCarrierCodes?: readonly string[];
  /** The database the app runs on; defaults to `DATABASE_URL` (a scratch `_test` database of one spec, for example). */
  databaseUrl?: string;
  enabledFeatures?: string[];
  featuresDir?: string;
  /**
   * Test authenticator for `/admin`. Defaults to one that signs every request in as an OWNER (see `adminPrincipal`
   * for other roles). Pass `"production-default"` to run with the real session authenticator.
   */
  adminAuthenticator?: AdminAuthenticator | "production-default";
  /** Starts the default test authenticator as another role, for permission matrix tests. */
  adminPrincipal?: { role: AdminRole };
  /** Other numbers for the named rate limits (default: the production ones). */
  rateLimits?: RateLimitOverrides;
  rateLimitStore?: "memory" | "redis";
  redisUrl?: string;
  rateLimitKeyPrefix?: string;
  /** A controlled clock for session expiry (use with `"production-default"`). */
  clock?: Clock;
  /** Shipping provider modules mounted as if enabled, for example `testShippingProviders()` (no package under packages/providers is read). */
  extraShippingProviders?: LoadedShippingProvider[];
  /** Payment provider modules mounted as if `PAYMENT_PROVIDERS_ENABLED` named them, for example `testPaymentProviders()` (no package under packages/providers is read). */
  extraPaymentProviders?: LoadedPaymentProvider[];
  /** Email provider module mounted as if `EMAIL_PROVIDER` named it, for example `testEmailProviders()` (no package under packages/providers is read). */
  extraEmailProviders?: LoadedEmailProvider[];
  /** `EMAIL_FROM`; defaults to `TEST_EMAIL_FROM` (`null`: unset). */
  emailFrom?: { address: string; displayName: string | null } | null;
  /** `EMAIL_REPLY_TO`; defaults to unset. */
  emailReplyTo?: { address: string; displayName: string | null } | null;
  /** `STOREFRONT_PUBLIC_URL` as the API reads it; defaults to `TEST_STOREFRONT_PUBLIC_URL` (`null`: unset). */
  storefrontPublicUrl?: string | null;
  /** A shorter send timeout or another pacing of the email sender. */
  emailDeliveryTuning?: Partial<EmailDeliveryTuning>;
  /** A shorter time limit of one payment provider call, so a hanging provider times out quickly in a spec. */
  paymentCallTimeoutMs?: number;
  /** Shorter limits for the shipment provider calls, so a hanging carrier times out quickly in a spec. */
  shipmentCallTimeouts?: Partial<ShipmentCallTimeouts>;
  /** Extra modules loaded like enabled features, for probe controllers. */
  extraFeatures?: LoadedFeature[];
  adminCookieSecure?: boolean;
  adminSessionIdleMinutes?: number;
  adminSessionMaxHours?: number;
  storeCookieSecure?: boolean;
  customerSessionIdleMinutes?: number;
  customerSessionMaxHours?: number;
  /** `CART_TTL_DAYS`; defaults to 30. */
  cartTtlDays?: number;
  /** `ORDER_PAYMENT_TTL_MINUTES`; defaults to 30. */
  orderPaymentTtlMinutes?: number;
  /** `ORDER_GUEST_ACCESS_DAYS`; defaults to 90. */
  orderGuestAccessDays?: number;
  /** `ORDER_COD_DISPATCH_TTL_HOURS`; defaults to 72. */
  orderCodDispatchTtlHours?: number;
  /** `PAYMENT_COD_ENABLED` and `PAYMENT_COD_MAX_AMOUNT`; defaults to COD off. */
  cashOnDelivery?: { enabled: boolean; maxAmount: number | null };
  /**
   * `MAX_OPEN_ORDERS`; defaults to a huge number here, NOT to 3: many specs place more than 3 orders for one email in one
   * app. The specs of the limit itself (`checkout-open-orders.spec.ts`) pass the number they test.
   */
  maxOpenOrders?: number;
  /** `ORDER_TOKEN_SECRET`; defaults to `TEST_ORDER_TOKEN_SECRET`. */
  orderTokenSecret?: string;
  /** `TRUST_PROXY`, the number of trusted proxy hops; defaults to 0 (off). */
  trustProxy?: number;
  /** `SCHEDULER_ENABLED`; defaults to FALSE here so a spec stays deterministic (jobs are called directly). */
  schedulerEnabled?: boolean;
  /** `SCHEDULER_INTERVAL_SECONDS`; defaults to 60. */
  schedulerIntervalSeconds?: number;
  /** `SHOP_CURRENCY`; defaults to UAH. */
  shopCurrency?: string;
  /** `LOW_STOCK_THRESHOLD`; defaults to 5. */
  lowStockThreshold?: number;
  /** `PRICES_INCLUDE_TAX`; defaults to true. */
  pricesIncludeTax?: boolean;
  /** `DEFAULT_LOCALE`; defaults to `uk`. Must be one of `locales`. */
  defaultLocale?: string;
  /** `LOCALES`; defaults to `uk`, `en`. */
  locales?: string[];
  /** `MEDIA_STORAGE_DRIVER`; without it uploads are switched off (see `startMediaApp` in media-app.ts). */
  mediaStorageDriver?: "local" | "none";
  mediaDir?: string;
  mediaPublicBaseUrl?: string;
  mediaMaxBytes?: number;
  mediaMaxPixels?: number;
  /** Other processing slots, waits and budgets of the media upload. */
  mediaTuning?: Partial<MediaTuning>;
  /** `SEARCH_ENABLED` and `MEILI_*`; defaults to search off (see `search-world.ts` for a scoped key on a fresh prefix). */
  search?: SearchEnv;
  /** Shorter engine timeouts of catalog search. */
  searchTuning?: Partial<SearchTuning>;
  /** `SECRETS_ENCRYPTION_KEY` and its predecessor as `loadEnv` parses them; defaults to none (the store is off). */
  secretsKeyRing?: SecretsKeyRing;
  /** Where the integration store looks for provider packages; defaults to nowhere, so no real package is read. */
  integrationProvidersDir?: string;
  /** The environment the integration store checks for overrides; defaults to an empty one. */
  integrationEnvironment?: Readonly<Record<string, string | undefined>>;
  /** `EMAIL_PROVIDER` is absent: an activated stored credential may send. Defaults to the env-selected provider. */
  emailRouteDelegated?: boolean;
  paymentDelegated?: boolean;
  shippingDelegated?: boolean;
}

export async function startApp(options: StartAppOptions = {}): Promise<RunningApp> {
  const authenticator =
    options.adminAuthenticator ?? new AllowAllAdminAuthenticator(options.adminPrincipal?.role);
  const stubOnlyCodes = options.stubOnlyCodCarrierCodes;
  const app = await createApp(
    {
      databaseUrl: options.databaseUrl ?? requireEnv("DATABASE_URL"),
      rateLimitStore: options.rateLimitStore,
      redisUrl: options.redisUrl,
      enabledFeatures: options.enabledFeatures ?? [],
      featuresDir: options.featuresDir,
      adminCookieSecure: options.adminCookieSecure,
      adminSessionIdleMinutes: options.adminSessionIdleMinutes,
      adminSessionMaxHours: options.adminSessionMaxHours,
      storeCookieSecure: options.storeCookieSecure,
      customerSessionIdleMinutes: options.customerSessionIdleMinutes,
      customerSessionMaxHours: options.customerSessionMaxHours,
      cartTtlDays: options.cartTtlDays,
      orderPaymentTtlMinutes: options.orderPaymentTtlMinutes,
      orderGuestAccessDays: options.orderGuestAccessDays,
      orderCodDispatchTtlHours: options.orderCodDispatchTtlHours,
      cashOnDelivery: options.cashOnDelivery,
      orderTokenSecret: options.orderTokenSecret ?? TEST_ORDER_TOKEN_SECRET,
      secretsKeyRing: options.secretsKeyRing ?? null,
      emailProviderDelegated: options.emailRouteDelegated ?? false,
      paymentDelegated: options.paymentDelegated ?? false,
      shippingDelegated: options.shippingDelegated ?? false,
      emailFrom: options.emailFrom === null ? undefined : (options.emailFrom ?? TEST_EMAIL_FROM),
      emailReplyTo: options.emailReplyTo ?? undefined,
      storefrontPublicUrl:
        options.storefrontPublicUrl === null
          ? undefined
          : (options.storefrontPublicUrl ?? TEST_STOREFRONT_PUBLIC_URL),
      maxOpenOrders: options.maxOpenOrders ?? TEST_MAX_OPEN_ORDERS,
      trustProxy: options.trustProxy,
      schedulerEnabled: options.schedulerEnabled ?? false,
      schedulerIntervalSeconds: options.schedulerIntervalSeconds,
      shopCurrency: options.shopCurrency,
      lowStockThreshold: options.lowStockThreshold,
      pricesIncludeTax: options.pricesIncludeTax,
      defaultLocale: options.defaultLocale,
      locales: options.locales,
      mediaStorageDriver: options.mediaStorageDriver,
      mediaDir: options.mediaDir,
      mediaPublicBaseUrl: options.mediaPublicBaseUrl,
      mediaMaxBytes: options.mediaMaxBytes,
      mediaMaxPixels: options.mediaMaxPixels,
      search: options.search,
    },
    {
      ...(stubOnlyCodes === undefined
        ? {}
        : {
            composeTestApp: async (root, adapter, logger) => {
              const testing = await Test.createTestingModule({ imports: [root] })
                .overrideProvider(STUB_ONLY_COD_CARRIER_CODES)
                .useValue(Object.freeze([...stubOnlyCodes]))
                .compile();
              return testing.createNestApplication<NestExpressApplication>(adapter, { logger });
            },
          }),
      adminAuthenticator: authenticator === "production-default" ? undefined : authenticator,
      rateLimits: options.rateLimits,
      rateLimitKeyPrefix: options.rateLimitKeyPrefix,
      clock: options.clock,
      scrypt: TEST_SCRYPT_PARAMS,
      extraFeatures: options.extraFeatures,
      extraShippingProviders: options.extraShippingProviders,
      extraEmailProviders: options.extraEmailProviders,
      extraPaymentProviders: options.extraPaymentProviders,
      emailDeliveryTuning: options.emailDeliveryTuning,
      shipmentCallTimeouts: options.shipmentCallTimeouts,
      paymentCallTimeoutMs: options.paymentCallTimeoutMs,
      mediaTuning: options.mediaTuning,
      searchTuning: options.searchTuning,
      integrationProvidersDir: options.integrationProvidersDir ?? "",
      integrationEnvironment: options.integrationEnvironment ?? {},
    },
  );
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address() as { port: number };
  return { app, baseUrl: `http://127.0.0.1:${address.port}` };
}
