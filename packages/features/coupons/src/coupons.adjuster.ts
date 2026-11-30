import { Injectable, Logger } from "@nestjs/common";
import {
  PriceAdjuster,
  type PriceAdjusterContext,
  type PriceAdjusterPort,
  type PriceAdjusterRequest,
  type PriceAdjusterResult,
} from "@fluxkit/api-kit";
import { COUPONS_SOURCE, couponEvaluation } from "./candidate.js";
import { normalizeCouponCode } from "./code.js";
import { findCouponByCode, lockCouponByCode, withChildren } from "./coupon.reader.js";
import { couponTermsViolations } from "./definition.js";

const UNAVAILABLE: PriceAdjusterResult = Object.freeze({ kind: "unavailable" });

/**
 * The coupons price adjuster (discounts plan 4.1, 5 and 6.1; contract `docs/contracts/README.md`, "Pricing extension
 * points"). At placement it locks the definition row by its normalized code (`FOR UPDATE`, held until the checkout
 * commits), reads the currency and target rows after that lock, then samples the host clock, so the dates are checked
 * at the order's placement time and no TTL is spent waiting. A preview reads the same rows without a lock. It returns
 * facts only (the candidate and its use limits): core computes the money, the host counts uses and applies the limits
 * and the guest rule (owner answer 4A). Never logs or returns the code in an error.
 */
@Injectable()
@PriceAdjuster({ id: "coupons", source: COUPONS_SOURCE, step: "discount", order: 0 })
export class CouponsPriceAdjuster implements PriceAdjusterPort {
  private readonly logger = new Logger(CouponsPriceAdjuster.name);

  async evaluate(
    request: PriceAdjusterRequest,
    context: PriceAdjusterContext,
  ): Promise<PriceAdjusterResult> {
    // A host-valid code that can never be a coupon code (2 or 33 to 64 characters) is not looked up.
    const code = normalizeCouponCode(request.code);
    if (code === null) {
      return UNAVAILABLE;
    }
    const parent =
      context.purpose === "placement"
        ? await lockCouponByCode(context.read, code)
        : await findCouponByCode(context.read, code);
    if (parent === undefined) {
      return UNAVAILABLE;
    }
    const definition = await withChildren(context.read, parent);
    // The clock only after the lock and the reads (plan 6.1 step 4): the host's first reading is the placement time.
    const now = context.now();
    const violations = couponTermsViolations(definition);
    if (violations.length > 0 && definition.active && !definition.deleted) {
      // Rows written around the admin service: never applied (`couponEvaluation` refuses them too), and visible to the
      // operator by definition id and rule names only, never the code.
      this.logger.error(
        `Coupon definition ${definition.id} breaks definition rules (${violations.map((v) => v.rule).join(", ")}); it is not applied`,
      );
    }
    return couponEvaluation(definition, { now, currency: request.currency });
  }
}
