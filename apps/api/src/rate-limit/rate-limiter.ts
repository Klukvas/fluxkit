import { Inject, Injectable, Optional } from "@nestjs/common";
import type { FeatureRateLimitName } from "@fluxkit/api-kit";
import { CLOCK, type Clock } from "../auth/clock.js";
import { IpWindowLimiter, type ThrottleDecision, type WindowLimit } from "./ip-window-limiter.js";
import { WINDOW_STORE, MemoryWindowStore, type WindowStore } from "./window-store.js";

/**
 * The named per-address limits of the store (ADR 0016, plan "Config" and "Security"). The numbers are internal
 * defaults, not a public contract. `login` and `registration` are for the customer routes of step 3b; the admin login
 * keeps its own `LoginThrottle` window.
 */
export const RATE_LIMITS = Object.freeze({
  login: { maxAttempts: 20, windowMinutes: 10 },
  registration: { maxAttempts: 10, windowMinutes: 60 },
  checkout: { maxAttempts: 10, windowMinutes: 10 },
  orderLookup: { maxAttempts: 20, windowMinutes: 10 },
  guestCancel: { maxAttempts: 20, windowMinutes: 10 },
  cartWrite: { maxAttempts: 120, windowMinutes: 1 },
  // ADR 0028: image uploads, per signed-in admin user (admins in one office share an address).
  mediaUpload: { maxAttempts: 60, windowMinutes: 10 },
  // ADR 0029 decision 13: the provider connection check calls a carrier under the shop's key; per signed-in admin user.
  shippingCheck: { maxAttempts: 30, windowMinutes: 10 },
  // ADR 0029 decision 5 (numbers fixed in plan step 6): the store options read the cart and may ask a carrier for an
  // estimate; the lookups proxy anonymous requests to a carrier under the shop's key (a picker types, debounced 300 ms).
  shippingOptions: { maxAttempts: 30, windowMinutes: 1 },
  shippingLookup: { maxAttempts: 60, windowMinutes: 1 },
  // ADR 0031 decision 16: the reset request per address and, counted by the service, per requested email (a mail bomb
  // against one inbox from many addresses); the token confirmations (reset and verify share one window); a new
  // verification mail per signed-in customer. The per-email database count of reset tokens spans instances.
  passwordReset: { maxAttempts: 5, windowMinutes: 15 },
  passwordResetEmail: { maxAttempts: 5, windowMinutes: 15 },
  passwordResetConfirm: { maxAttempts: 10, windowMinutes: 10 },
  verificationResend: { maxAttempts: 3, windowMinutes: 60 },
  // ADR 0031 decision 15: the admin test send goes through the real provider (quota and reputation); per signed-in admin user.
  emailTest: { maxAttempts: 5, windowMinutes: 60 },
  // Email review F2: a resend goes to a customer or guest through the real provider (quota, reputation); per admin user.
  emailResend: { maxAttempts: 30, windowMinutes: 60 },
  // ADR 0032 decisions 12 and 14: the payment webhook, per address; generous because the provider's addresses are
  // unknown (M25) and one address may carry every notification of the shop.
  emailWebhook: { maxAttempts: 300, windowMinutes: 1 },
  paymentWebhook: { maxAttempts: 300, windowMinutes: 1 },
  // ADR 0032 decision 14 (numbers of the refund and resync windows fixed in plan step 8, open question 8): a new payment
  // attempt calls the provider and makes an invoice; the status reads may read the provider (single flight per attempt);
  // refunds move money and resyncs call the provider, per signed-in admin user.
  paymentCreate: { maxAttempts: 10, windowMinutes: 10 },
  paymentStatus: { maxAttempts: 60, windowMinutes: 10 },
  paymentRefund: { maxAttempts: 20, windowMinutes: 10 },
  paymentResync: { maxAttempts: 30, windowMinutes: 10 },
  // ADR 0033 decision 13 (plan section 7): the self-service export per customer, counted by the service (5 a day); the
  // admin export of a request's subject per signed-in admin user.
  accountAddressWrite: { maxAttempts: 30, windowMinutes: 10 },
  dataExport: { maxAttempts: 5, windowMinutes: 24 * 60 },
  privacyExport: { maxAttempts: 30, windowMinutes: 60 },
  // ADR 0033 decision 13: the account deletion per customer, counted by the service (password guessing on a stolen session).
  accountDelete: { maxAttempts: 5, windowMinutes: 60 },
  // ADR 0034 decision 10: catalog search and suggestions, per address (a suggestion box types, debounced 200 ms).
  // ADR 0036: a search costs 1 to 20 engine requests (a Ukrainian multi-word query with 8 facet groups that is relaxed),
  // so the search window is half the suggest window (at most 1 200 engine requests a minute per address).
  search: { maxAttempts: 60, windowMinutes: 1 },
  searchSuggest: { maxAttempts: 120, windowMinutes: 1 },
  // Plan docs/plans/2026-11-14-catalog-rate-limits.md: the plain catalog reads (products, one product, categories, config,
  // banners) share one window per address. A shopper's browser never calls them (pages are rendered by the Next server),
  // so the window is for scripts that read `/store/*` through the edge; 5 a second leaves room for an honest integration.
  catalogRead: { maxAttempts: 300, windowMinutes: 1 },
  contentRead: { maxAttempts: 120, windowMinutes: 1 },
  sitemapRead: { maxAttempts: 10, windowMinutes: 1 },
  // Discounts plan 10: applying and removing a discount code through the cart extension port, counted by
  // `CartExtensionService` before the shopper is resolved, successes and refusals alike: per client address, and per cart
  // credential when the request carries one. Removal has its own budgets, so a shopper can drop a code after apply ran out.
  couponApply: { maxAttempts: 20, windowMinutes: 10 },
  couponApplyCart: { maxAttempts: 10, windowMinutes: 10 },
  couponRemove: { maxAttempts: 20, windowMinutes: 10 },
  couponRemoveCart: { maxAttempts: 10, windowMinutes: 10 },
} satisfies Record<string, WindowLimit>);

export type RateLimitName = keyof typeof RATE_LIMITS;

/**
 * Who a limit counts: the client address (`request.ip`), the signed-in admin user of an `/admin` route, or a key the
 * service chooses (`account`: a requested email, a customer id; for the coupon windows the client address and the cart
 * credential, counted inside the cart extension port because the route belongs to a feature), counted by the service
 * itself with `RateLimiter.attempt` because the guard cannot know the key before the body is read.
 *
 * `proxiedClientAddress` is the client address of a request that came through the trusted proxies. With `TRUST_PROXY`
 * above 0 the API must be reachable only through them, so a request that carries no forwarded hop comes from inside the
 * deployment (the storefront's Next server rendering a page, one address for every shopper) and is not counted. With
 * `TRUST_PROXY=0` it is the same as `clientAddress`.
 */
export type RateLimitSubject = "clientAddress" | "proxiedClientAddress" | "adminUser" | "account";

/**
 * The subject of each named limit. It belongs to the limit, not to the route, so a route cannot count an upload by address
 * by mistake. `adminUser` needs a route behind `AdminGuard` (the guard sets the principal before route guards run).
 */
export const RATE_LIMIT_SUBJECTS: Readonly<Record<RateLimitName, RateLimitSubject>> = Object.freeze(
  {
    login: "clientAddress",
    registration: "clientAddress",
    checkout: "clientAddress",
    orderLookup: "clientAddress",
    guestCancel: "clientAddress",
    cartWrite: "clientAddress",
    mediaUpload: "adminUser",
    shippingCheck: "adminUser",
    shippingOptions: "clientAddress",
    shippingLookup: "clientAddress",
    passwordReset: "clientAddress",
    passwordResetEmail: "account",
    passwordResetConfirm: "clientAddress",
    verificationResend: "account",
    emailTest: "adminUser",
    emailResend: "adminUser",
    paymentWebhook: "clientAddress",
    emailWebhook: "clientAddress",
    paymentCreate: "clientAddress",
    paymentStatus: "clientAddress",
    paymentRefund: "adminUser",
    paymentResync: "adminUser",
    accountAddressWrite: "account",
    dataExport: "account",
    privacyExport: "adminUser",
    accountDelete: "account",
    search: "clientAddress",
    searchSuggest: "clientAddress",
    catalogRead: "proxiedClientAddress",
    contentRead: "proxiedClientAddress",
    sitemapRead: "proxiedClientAddress",
    couponApply: "account",
    couponApplyCart: "account",
    couponRemove: "account",
    couponRemoveCart: "account",
  } satisfies Record<RateLimitName, RateLimitSubject> &
    Record<FeatureRateLimitName, "clientAddress" | "proxiedClientAddress">,
);

export const RATE_LIMIT_NAMES = Object.freeze(Object.keys(RATE_LIMITS) as RateLimitName[]);

export type RateLimitOverrides = Partial<Record<RateLimitName, WindowLimit>>;

/** Metadata key set by `@RateLimit` and read by `RateLimitGuard`. */
export const RATE_LIMIT_KEY = "fluxkit:rate-limit";

export const RATE_LIMIT_OVERRIDES = Symbol("RATE_LIMIT_OVERRIDES");

/**
 * Named fixed windows in the selected store; different names never share counts.
 */
@Injectable()
export class RateLimiter {
  private readonly store: WindowStore;
  private readonly limits = new Map<RateLimitName, WindowLimit>();

  constructor(
    @Inject(CLOCK) clock: Clock,
    @Inject(RATE_LIMIT_OVERRIDES) overrides: RateLimitOverrides = {},
    @Optional() @Inject(WINDOW_STORE) store?: WindowStore,
  ) {
    this.store = store ?? new MemoryWindowStore(clock);
    for (const name of RATE_LIMIT_NAMES) {
      const limit = overrides[name] ?? RATE_LIMITS[name];
      new IpWindowLimiter(clock, limit); // Validate overrides at startup, including memory bounds.
      this.limits.set(name, limit);
    }
  }

  async attempt(name: RateLimitName, client: string): Promise<ThrottleDecision> {
    const limit = this.limits.get(name);
    if (limit === undefined) throw new Error(`Unknown rate limit "${String(name)}"`);
    return this.store.hit(name, client, limit);
  }
}
