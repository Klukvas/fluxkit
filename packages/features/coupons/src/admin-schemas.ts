import { DISCOUNT_CODE_RAW_MAX_LENGTH } from "@fluxkit/core";
import { z } from "zod";
import { COUPON_SCOPES, COUPON_TYPES, MAX_COUPON_TARGETS } from "./definition.js";

/*
 * Request shapes of the coupon admin routes (`docs/api/features-coupons.md`, discounts plan 9): structure only. Whether a
 * code is a coupon code is `normalizeCouponCode`'s decision; whether the terms make a valid definition is
 * `couponTermsViolations`'s (the same rules the adjuster re-checks); whether targets exist is the host's
 * `DISCOUNT_TARGETS` port. Numbers are JSON integers; amounts in minor units.
 */

/** ISO 8601 with `Z` or an offset, as an instant. */
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

const integer = z.number().int();

const currencyRow = z.strictObject({
  currency: z.string().min(1).max(8),
  fixedAmount: integer.nullable().optional(),
  minimumSubtotal: integer.nullable().optional(),
});

const fields = {
  basisPoints: integer.nullable().optional(),
  targets: z.array(z.string().max(64)).max(MAX_COUPON_TARGETS).optional(),
  allowSaleItems: z.boolean().optional(),
  startsAt: instant.nullable().optional(),
  endsAt: instant.nullable().optional(),
  totalLimit: integer.nullable().optional(),
  perCustomerLimit: integer.nullable().optional(),
  currencies: z.array(currencyRow).max(200).optional(),
};

/** `POST /admin/coupons`: always created inactive (no `active` field); activation is an explicit PATCH. */
export const createCouponSchema = z.strictObject({
  code: z.string().min(1).max(DISCOUNT_CODE_RAW_MAX_LENGTH),
  type: z.enum(COUPON_TYPES),
  scope: z.enum(COUPON_SCOPES),
  ...fields,
});

/**
 * `PATCH /admin/coupons/{id}`: `revision` (the one last read) is required; only the sent fields change; `targets` and
 * `currencies` replace the whole set. `code` and `type` may be sent only with their stored values (they never change).
 */
export const updateCouponSchema = z.strictObject({
  revision: integer.min(1),
  code: z.string().min(1).max(DISCOUNT_CODE_RAW_MAX_LENGTH).optional(),
  type: z.enum(COUPON_TYPES).optional(),
  scope: z.enum(COUPON_SCOPES).optional(),
  active: z.boolean().optional(),
  ...fields,
});

export const couponIdSchema = z.guid();

/** `POST /admin/coupons/code-suggestions` takes no body: none, or `{}`. */
export const codeSuggestionBodySchema = z.strictObject({});

const integerString = z.string().regex(/^\d{1,9}$/, "must be a non-negative integer");
const pageNumber = integerString.transform(Number).pipe(z.number().int().min(1)).default(1);
const pageSize = (defaultSize: number, maxSize: number) =>
  integerString.transform(Number).pipe(z.number().int().min(1).max(maxSize)).default(defaultSize);
const booleanString = z.enum(["true", "false"]).transform((value) => value === "true");

/** The admin list: newest change first; deleted coupons only with `deleted=true` (then only those). */
export const listCouponsQuerySchema = z.strictObject({
  page: pageNumber,
  limit: pageSize(20, 100),
  active: booleanString.optional(),
  type: z.enum(COUPON_TYPES).optional(),
  deleted: booleanString.default(false),
});

/** A half-open UTC period `[from, to)`; the length rule (at most 366 days) is checked by the service. */
const period = { from: instant, to: instant };

export const couponUsesQuerySchema = z.strictObject({
  page: pageNumber,
  limit: pageSize(20, 100),
  from: period.from.optional(),
  to: period.to.optional(),
});

export const couponReportQuerySchema = z.strictObject(period);

export type CreateCouponBody = z.output<typeof createCouponSchema>;
export type UpdateCouponBody = z.output<typeof updateCouponSchema>;
export type ListCouponsQuery = z.output<typeof listCouponsQuerySchema>;
export type CouponUsesQuery = z.output<typeof couponUsesQuerySchema>;
export type CouponReportQuery = z.output<typeof couponReportQuerySchema>;
