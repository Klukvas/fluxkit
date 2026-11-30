import { Inject, Injectable } from "@nestjs/common";
import {
  DISCOUNT_HISTORY,
  DISCOUNT_HISTORY_MAX_DAYS,
  DISCOUNT_USES_MAX_OFFSET,
  type DiscountHistoryPeriod,
  type DiscountHistoryReader,
  type FieldError,
} from "@fluxkit/api-kit";
import { couponNotFound } from "./admin-problems.js";
import type { AdminCouponReport, AdminCouponUse, Paged } from "./admin-responses.js";
import type { CouponReportQuery, CouponUsesQuery } from "./admin-schemas.js";
import { COUPONS_SOURCE } from "./candidate.js";
import { CouponRepository } from "./coupon.repository.js";
import { validationFailed } from "./problems.js";

const DAY_MS = 86_400_000;

/**
 * The errors of a half-open UTC period `[from, to)` (discounts plan 9): `to` after `from`, at most 366 days. Both or
 * neither of the two when `optional`. Pure; `undefined` fields are absent query parameters.
 */
export function periodErrors(
  from: Date | undefined,
  to: Date | undefined,
  optional: boolean,
): FieldError[] {
  if (from === undefined && to === undefined && optional) return [];
  if (from === undefined || to === undefined) {
    return [
      {
        path: from === undefined ? "from" : "to",
        code: "required",
        message: "Give both from and to, or neither.",
      },
    ];
  }
  if (to.getTime() <= from.getTime()) {
    return [{ path: "to", code: "out_of_range", message: "to must be after from." }];
  }
  if (to.getTime() - from.getTime() > DISCOUNT_HISTORY_MAX_DAYS * DAY_MS) {
    return [
      {
        path: "to",
        code: "out_of_range",
        message: `A period is at most ${String(DISCOUNT_HISTORY_MAX_DAYS)} days.`,
      },
    ];
  }
  return [];
}

function checkedPeriod(
  from: Date | undefined,
  to: Date | undefined,
  optional: boolean,
): DiscountHistoryPeriod | undefined {
  const errors = periodErrors(from, to, optional);
  if (errors.length > 0) throw validationFailed(errors);
  return from === undefined || to === undefined ? undefined : { from, to };
}

/**
 * A coupon's orders and the campaign report (discounts plan 9), read from core order history through the host's
 * `DISCOUNT_HISTORY` reader (no contact, email or customer id); the coupon codes come from the feature's own table.
 */
@Injectable()
export class CouponHistoryService {
  constructor(
    private readonly coupons: CouponRepository,
    @Inject(DISCOUNT_HISTORY) private readonly history: DiscountHistoryReader,
  ) {}

  async uses(id: string, query: CouponUsesQuery): Promise<Paged<AdminCouponUse>> {
    const period = checkedPeriod(query.from, query.to, true);
    const offset = (query.page - 1) * query.limit;
    if (offset > DISCOUNT_USES_MAX_OFFSET) {
      throw validationFailed([
        { path: "page", code: "too_big", message: "The page lies past the 10 000th order." },
      ]);
    }
    if ((await this.coupons.find(id)) === undefined) throw couponNotFound();
    const page = await this.history.uses({
      source: COUPONS_SOURCE,
      definitionId: id,
      limit: query.limit,
      offset,
      ...(period === undefined ? {} : { period }),
    });
    return { items: page.items, total: page.total, page: query.page, limit: query.limit };
  }

  async report(query: CouponReportQuery): Promise<AdminCouponReport> {
    const period = checkedPeriod(query.from, query.to, false);
    if (period === undefined) throw new Error("A report period is required");
    const report = await this.history.report({ source: COUPONS_SOURCE, period });
    const ids = [
      ...new Set([
        ...report.rows.map((row) => row.definitionId),
        ...report.refunds.map((row) => row.definitionId),
      ]),
    ];
    const codes = await this.coupons.codesOf(ids);
    const named = (definitionId: string) => codes.get(definitionId);
    return {
      asOf: report.asOf,
      from: report.from,
      to: report.to,
      rows: report.rows.map(({ definitionId, ...row }) => ({
        couponId: definitionId,
        code: named(definitionId)?.code ?? null,
        deleted: named(definitionId)?.deleted ?? true,
        ...row,
      })),
      refunds: report.refunds.map(({ definitionId, ...row }) => ({
        couponId: definitionId,
        code: named(definitionId)?.code ?? null,
        ...row,
      })),
    };
  }
}
