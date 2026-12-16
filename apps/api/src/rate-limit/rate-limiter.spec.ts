import { FEATURE_RATE_LIMIT_NAMES } from "@fluxkit/api-kit";
import { describe, expect, it } from "vitest";
import { FakeClock } from "../test/fake-clock.js";
import { RATE_LIMITS, RATE_LIMIT_NAMES, RATE_LIMIT_SUBJECTS, RateLimiter } from "./rate-limiter.js";

const START = "2030-05-01T10:00:00.000Z";

describe("RATE_LIMITS (internal defaults of ADR 0016 and the cart plan)", () => {
  it("gives every kit name an address window", () => {
    for (const name of FEATURE_RATE_LIMIT_NAMES) {
      expect(RATE_LIMITS).toHaveProperty(name);
      expect(["clientAddress", "proxiedClientAddress"]).toContain(RATE_LIMIT_SUBJECTS[name]);
    }
  });

  it("has exactly the limits of the plan", () => {
    expect(RATE_LIMITS).toEqual({
      login: { maxAttempts: 20, windowMinutes: 10 },
      registration: { maxAttempts: 10, windowMinutes: 60 },
      checkout: { maxAttempts: 10, windowMinutes: 10 },
      orderLookup: { maxAttempts: 20, windowMinutes: 10 },
      guestCancel: { maxAttempts: 20, windowMinutes: 10 },
      cartWrite: { maxAttempts: 120, windowMinutes: 1 },
      mediaUpload: { maxAttempts: 60, windowMinutes: 10 },
      shippingCheck: { maxAttempts: 30, windowMinutes: 10 },
      shippingOptions: { maxAttempts: 30, windowMinutes: 1 },
      shippingLookup: { maxAttempts: 60, windowMinutes: 1 },
      passwordReset: { maxAttempts: 5, windowMinutes: 15 },
      passwordResetEmail: { maxAttempts: 5, windowMinutes: 15 },
      passwordResetConfirm: { maxAttempts: 10, windowMinutes: 10 },
      verificationResend: { maxAttempts: 3, windowMinutes: 60 },
      emailTest: { maxAttempts: 5, windowMinutes: 60 },
      emailResend: { maxAttempts: 30, windowMinutes: 60 },
      emailWebhook: { maxAttempts: 300, windowMinutes: 1 },
      paymentWebhook: { maxAttempts: 300, windowMinutes: 1 },
      paymentCreate: { maxAttempts: 10, windowMinutes: 10 },
      paymentStatus: { maxAttempts: 60, windowMinutes: 10 },
      paymentRefund: { maxAttempts: 20, windowMinutes: 10 },
      paymentResync: { maxAttempts: 30, windowMinutes: 10 },
      accountAddressWrite: { maxAttempts: 30, windowMinutes: 10 },
      dataExport: { maxAttempts: 5, windowMinutes: 1440 },
      privacyExport: { maxAttempts: 30, windowMinutes: 60 },
      accountDelete: { maxAttempts: 5, windowMinutes: 60 },
      search: { maxAttempts: 60, windowMinutes: 1 },
      searchSuggest: { maxAttempts: 120, windowMinutes: 1 },
      catalogRead: { maxAttempts: 300, windowMinutes: 1 },
      contentRead: { maxAttempts: 120, windowMinutes: 1 },
      sitemapRead: { maxAttempts: 10, windowMinutes: 1 },
      couponApply: { maxAttempts: 20, windowMinutes: 10 },
      couponApplyCart: { maxAttempts: 10, windowMinutes: 10 },
      couponRemove: { maxAttempts: 20, windowMinutes: 10 },
      couponRemoveCart: { maxAttempts: 10, windowMinutes: 10 },
    });
    expect([...RATE_LIMIT_NAMES].sort()).toEqual(Object.keys(RATE_LIMITS).sort());
  });

  it("counts every limit per client address, except mediaUpload, shippingCheck, emailTest, emailResend, paymentRefund and paymentResync (per admin user, ADR 0028, ADR 0029, ADR 0031, ADR 0032) and the per-email and per-customer limits of ADR 0031 (counted by their service); catalogRead, contentRead and sitemapRead count only requests that came through the trusted proxies", () => {
    expect(RATE_LIMIT_SUBJECTS).toEqual({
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
      // Discounts plan 10: counted inside the cart extension port (per address and per cart credential).
      couponApply: "account",
      couponApplyCart: "account",
      couponRemove: "account",
      couponRemoveCart: "account",
    });
    expect(Object.isFrozen(RATE_LIMIT_SUBJECTS)).toBe(true);
  });
});

describe("RateLimiter (named limits, per client address)", () => {
  it.each(RATE_LIMIT_NAMES)("%s: allows its maximum and refuses the next attempt", async (name) => {
    const limiter = new RateLimiter(new FakeClock(START));
    const { maxAttempts, windowMinutes } = RATE_LIMITS[name];
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      expect((await limiter.attempt(name, "10.0.0.1")).allowed, `attempt ${attempt}`).toBe(true);
    }
    expect(await limiter.attempt(name, "10.0.0.1")).toEqual({
      allowed: false,
      retryAfterSeconds: windowMinutes * 60,
    });
  });

  it("keeps the counts of different names apart for one address", async () => {
    const limiter = new RateLimiter(new FakeClock(START));
    for (let attempt = 0; attempt < 10; attempt += 1) await limiter.attempt("checkout", "10.0.0.1");
    expect((await limiter.attempt("checkout", "10.0.0.1")).allowed).toBe(false);
    expect((await limiter.attempt("login", "10.0.0.1")).allowed).toBe(true);
    expect((await limiter.attempt("registration", "10.0.0.1")).allowed).toBe(true);
    expect((await limiter.attempt("cartWrite", "10.0.0.1")).allowed).toBe(true);
  });

  it("keeps the counts of different addresses apart within one name", async () => {
    const limiter = new RateLimiter(new FakeClock(START));
    for (let attempt = 0; attempt < 10; attempt += 1) await limiter.attempt("checkout", "10.0.0.1");
    expect((await limiter.attempt("checkout", "10.0.0.1")).allowed).toBe(false);
    expect((await limiter.attempt("checkout", "10.0.0.2")).allowed).toBe(true);
  });

  it("groups IPv6 addresses of one /64", async () => {
    const limiter = new RateLimiter(new FakeClock(START));
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      await limiter.attempt("checkout", `2001:db8:5:6::${attempt}`);
    }
    expect((await limiter.attempt("checkout", "2001:db8:5:6:aaaa::1")).allowed).toBe(false);
    expect((await limiter.attempt("checkout", "2001:db8:5:7::1")).allowed).toBe(true);
  });

  it("opens a new window when the old one ends", async () => {
    const clock = new FakeClock(START);
    const limiter = new RateLimiter(clock);
    for (let attempt = 0; attempt < 121; attempt += 1)
      await limiter.attempt("cartWrite", "10.0.0.1");
    expect((await limiter.attempt("cartWrite", "10.0.0.1")).allowed).toBe(false);
    clock.advanceMinutes(1);
    expect((await limiter.attempt("cartWrite", "10.0.0.1")).allowed).toBe(true);
  });

  it("takes overrides for tests and rejects an unknown name loudly", async () => {
    const limiter = new RateLimiter(new FakeClock(START), {
      checkout: { maxAttempts: 1, windowMinutes: 1 },
    });
    expect((await limiter.attempt("checkout", "10.0.0.1")).allowed).toBe(true);
    expect((await limiter.attempt("checkout", "10.0.0.1")).allowed).toBe(false);
    await expect(limiter.attempt("nope" as never, "10.0.0.1")).rejects.toThrow(
      /Unknown rate limit/,
    );
  });
});
