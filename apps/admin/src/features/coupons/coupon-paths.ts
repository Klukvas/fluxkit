import { buildPath } from "../../router/paths";
import { readEnum, writeQuery } from "../../router/query";
import { COUPON_TYPES, type CouponType, type ListCouponsOptions } from "./coupon-api";
import { COUPON_PATHS } from "./coupon-route-paths";
import { COUPON_LIST_LIMIT } from "./coupon-rules";

export { COUPON_PATHS };

const ACTIVE_STATES = ["active", "inactive"] as const;
export type CouponActiveFilter = (typeof ACTIVE_STATES)[number];
export const COUPON_ACTIVE_FILTERS = ACTIVE_STATES;

/** The list's state in the URL: the filters and the page (the API pages by number). */
export interface CouponListQuery {
  active?: CouponActiveFilter;
  type?: CouponType;
  /** Deleted coupons only (the API lists live ones without it). */
  deleted: boolean;
  page: number;
}

/** The API's offset cap of `(page - 1) * limit`. */
const MAX_OFFSET = 10_000;
const MAX_PAGE = Math.floor(MAX_OFFSET / COUPON_LIST_LIMIT) + 1;

/** Readers never throw: a hand-edited bad value is "no filter" or the first page. */
export function readCouponListQuery(params: URLSearchParams): CouponListQuery {
  const active = readEnum(params, "active", ACTIVE_STATES);
  const type = readEnum(params, "type", COUPON_TYPES);
  const text = params.get("page");
  const number = text !== null && /^\d{1,6}$/.test(text) ? Number(text) : 1;
  return {
    ...(active === undefined ? {} : { active }),
    ...(type === undefined ? {} : { type }),
    deleted: params.get("deleted") === "true",
    page: number >= 1 && number <= MAX_PAGE ? number : 1,
  };
}

export function writeCouponListQuery(query: CouponListQuery): string {
  return writeQuery(
    {
      active: query.active,
      type: query.type,
      deleted: query.deleted ? "true" : undefined,
      page: query.page,
    },
    { page: 1 },
  );
}

export function couponListHref(query: CouponListQuery): string {
  return `${COUPON_PATHS.list}${writeCouponListQuery(query)}`;
}

/** The API's query for the list. */
export function listOptionsOf(query: CouponListQuery): ListCouponsOptions {
  return {
    page: query.page,
    limit: COUPON_LIST_LIMIT,
    ...(query.active === undefined ? {} : { active: query.active === "active" ? "true" : "false" }),
    ...(query.type === undefined ? {} : { type: query.type }),
    ...(query.deleted ? { deleted: "true" as const } : {}),
  };
}

export function couponHref(id: string): string {
  return buildPath(COUPON_PATHS.detail, { id });
}

/** The pager works in offsets (`ListPager`); the API in page numbers. */
export function offsetOfPage(page: number, limit = COUPON_LIST_LIMIT): number {
  return (page - 1) * limit;
}

export function pageOfOffset(offset: number, limit = COUPON_LIST_LIMIT): number {
  return Math.floor(offset / limit) + 1;
}
