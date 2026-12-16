import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { FEATURE_RATE_LIMIT_NAMES, type FeatureRateLimitName } from "@fluxkit/api-kit";
import { FEATURE_RATE_LIMIT_KEY } from "@fluxkit/api-kit/internal";
import type { Request } from "express";
import { tooManyRequests } from "../common/problem.js";
import { clientKeyOf } from "./rate-limit.guard.js";
import { RATE_LIMIT_SUBJECTS, RateLimiter, type RateLimitName } from "./rate-limiter.js";

const featureNames = new Set<string>(FEATURE_RATE_LIMIT_NAMES satisfies readonly RateLimitName[]);

/** Only kit metadata opts in. Core routes already have a route guard. */
@Injectable()
export class FeatureRateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const name = this.reflector.getAllAndOverride<FeatureRateLimitName | undefined>(
      FEATURE_RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (name === undefined) return true;
    if (!featureNames.has(name)) throw new Error("Unknown feature rate limit");
    const subject = RATE_LIMIT_SUBJECTS[name];
    if (subject !== "clientAddress" && subject !== "proxiedClientAddress") {
      throw new Error(`Feature rate limit "${name}" requires an address subject`);
    }
    const key = clientKeyOf(name, context.switchToHttp().getRequest<Request>());
    if (key === undefined) return true;
    const decision = await this.limiter.attempt(name, key);
    if (!decision.allowed) {
      throw tooManyRequests("Too many requests. Try again later.", decision.retryAfterSeconds);
    }
    return true;
  }
}
