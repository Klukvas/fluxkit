import { FeatureRateLimit } from "@fluxkit/api-kit";
import { FEATURE_RATE_LIMIT_KEY } from "@fluxkit/api-kit/internal";
import { SetMetadata, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { expect, it } from "vitest";
import { FakeClock } from "../test/fake-clock.js";
import { FeatureRateLimitGuard } from "./feature-rate-limit.guard.js";
import { RateLimiter } from "./rate-limiter.js";

@FeatureRateLimit("contentRead")
class Probe {
  list(): string {
    return "ok";
  }

  @FeatureRateLimit("sitemapRead")
  sitemap(): string {
    return "ok";
  }

  @SetMetadata(FEATURE_RATE_LIMIT_KEY, "catalogRead")
  invalid(): string {
    return "unreachable";
  }
}

function contextFor(handler: () => string, ips: string[] = ["203.0.113.1"]) {
  const request = { app: { get: () => 1 }, ips, ip: ips[0] };
  return {
    getType: () => "http",
    getHandler: () => handler,
    getClass: () => Probe,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function build() {
  const clock = new FakeClock("2030-04-01T08:00:00.000Z");
  const limit = { maxAttempts: 1, windowMinutes: 1 };
  return new FeatureRateLimitGuard(
    new Reflector(),
    new RateLimiter(clock, {
      contentRead: limit,
      sitemapRead: limit,
    }),
  );
}

it("checks HTTP metadata only and rejects names outside the kit", async () => {
  const guard = build();
  const rpc = { getType: () => "rpc" } as unknown as ExecutionContext;
  expect(await guard.canActivate(rpc)).toBe(true);
  await expect(guard.canActivate(contextFor(Probe.prototype.invalid))).rejects.toThrow(
    "Unknown feature rate limit",
  );
});

it("honours handler overrides, address isolation and the internal read exemption", async () => {
  const guard = build();
  for (const handler of [Probe.prototype.list, Probe.prototype.sitemap]) {
    expect(await guard.canActivate(contextFor(handler))).toBe(true);
    await expect(guard.canActivate(contextFor(handler))).rejects.toMatchObject({
      code: "too_many_requests",
      headers: { "Retry-After": "60" },
    });
    expect(await guard.canActivate(contextFor(handler, ["203.0.113.2"]))).toBe(true);
    expect(await guard.canActivate(contextFor(handler, []))).toBe(true);
    expect(await guard.canActivate(contextFor(handler, []))).toBe(true);
  }
});
