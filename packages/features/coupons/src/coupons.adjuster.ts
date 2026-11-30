import { Injectable, Logger } from "@nestjs/common";
import {
  PriceAdjuster,
  type PriceAdjusterContext,
  type PriceAdjusterPort,
  type PriceAdjusterRequest,
  type PriceAdjusterResult,
} from "@fluxkit/api-kit";
import { COUPONS_SOURCE, couponEvaluation, isLiveAt } from "./candidate.js";
import { normalizeCouponCode } from "./code.js";
import { findCouponByCode, lockCouponByCode, withChildren } from "./coupon.reader.js";
import { couponTermsViolations, type CouponDefinition } from "./definition.js";

const UNAVAILABLE: PriceAdjusterResult = Object.freeze({ kind: "unavailable" });

/**
 * The coupons price adjuster (discounts plan 4.1, 5 and 6.1; contract `docs/contracts/README.md`, "Pricing extension
 * points"). At placement it takes a SHARE lock on the definition row by its normalized code (`FOR SHARE`, held until the
 * checkout commits; an admin edit's `FOR UPDATE` waits for it and the placement waits for an edit), then samples the
 * host clock, so the dates are checked at the order's placement time and no TTL is spent waiting. Only a definition that
 * is live at that time (active, not deleted, inside `[startsAt, endsAt)`) gets its currency and target rows read, so an
 * inactive code costs the same statements as an unknown one. A preview reads the same rows without a lock. It returns
 * facts only (the candidate and its use limits): core computes the money, the host counts uses under its own use lock and
 * applies the limits and the guest rule (owner answer 4A). Never logs or returns the code in an error.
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
    const isPlacement = context.purpose === "placement";
    const parent = isPlacement
      ? await lockCouponByCode(context.read, code)
      : await findCouponByCode(context.read, code);
    if (parent === undefined) {
      return UNAVAILABLE;
    }
    // The clock only after the lock (plan 6.1 step 4): the host's first reading is the placement time.
    const now = context.now();
    if (!isLiveAt(parent, now)) {
      return UNAVAILABLE;
    }
    const definition = await withChildren(context.read, parent);
    if (isPlacement) {
      this.reportBrokenDefinition(definition);
    }
    return couponEvaluation(definition, { now, currency: request.currency });
  }

  /**
   * A live definition that breaks a rule was written around the admin service: never applied (`couponEvaluation` refuses
   * it) and logged for the operator by id and rule names only, never the code. Placement only: there the row lock keeps
   * the parent and its children of one revision, while a preview's separate statements may straddle an edit's commit.
   */
  private reportBrokenDefinition(definition: CouponDefinition): void {
    const violations = couponTermsViolations(definition);
    if (violations.length > 0) {
      this.logger.error(
        `Coupon definition ${definition.id} breaks definition rules (${violations.map((v) => v.rule).join(", ")}); it is not applied`,
      );
    }
  }
}
