import "reflect-metadata";
import { expect, it } from "vitest";
import { FEATURE_RATE_LIMIT_NAMES, FeatureRateLimit } from "./index.js";
import { FEATURE_RATE_LIMIT_KEY } from "./internal.js";

@FeatureRateLimit("contentRead")
class Probe {
  @FeatureRateLimit("sitemapRead")
  sitemap(): string {
    return "ok";
  }
}

it("pins the feature windows and writes only the selected name on each target", () => {
  expect(FEATURE_RATE_LIMIT_NAMES).toEqual(["contentRead", "sitemapRead"]);
  expect(FEATURE_RATE_LIMIT_KEY).toBe("fluxkit:feature-rate-limit");
  expect(Reflect.getMetadata(FEATURE_RATE_LIMIT_KEY, Probe)).toBe("contentRead");
  expect(Reflect.getMetadata(FEATURE_RATE_LIMIT_KEY, Probe.prototype.sitemap)).toBe("sitemapRead");
});
