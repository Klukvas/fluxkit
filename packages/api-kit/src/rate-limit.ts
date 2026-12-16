import { SetMetadata } from "@nestjs/common";

export const FEATURE_RATE_LIMIT_KEY = "fluxkit:feature-rate-limit";
export const FEATURE_RATE_LIMIT_NAMES = Object.freeze(["contentRead", "sitemapRead"] as const);
export type FeatureRateLimitName = (typeof FEATURE_RATE_LIMIT_NAMES)[number];

/** Select an address window for a feature controller or override it on one handler. */
export const FeatureRateLimit = (name: FeatureRateLimitName): MethodDecorator & ClassDecorator =>
  SetMetadata(FEATURE_RATE_LIMIT_KEY, name);
