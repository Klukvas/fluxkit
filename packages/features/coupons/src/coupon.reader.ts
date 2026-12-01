import type { TransactionReadPort, TransactionReadRow } from "@fluxkit/api-kit";
import { couponLockKey } from "./code.js";
import {
  COUPON_SCOPES,
  COUPON_TYPES,
  type CouponCurrencyTerms,
  type CouponDefinition,
  type CouponScope,
  type CouponType,
} from "./definition.js";

/*
 * Reads one coupon definition through the host's `TransactionReadPort` (discounts plan 4.1 and 6.1 step 3): inside the
 * caller's transaction, feature tables only, every value a bound parameter. Rows come back as the driver returns them, so
 * each column is decoded and checked here; a row that does not decode is a schema bug and throws (with no code in the
 * message). Timestamps are read as epoch milliseconds rounded UP: for an integer-millisecond clock, `now >= ceil(start)`
 * and `now < ceil(end)` are exactly `now >= start` and `now < end`, so a microsecond bound never moves the window.
 */

type CouponParent = Omit<CouponDefinition, "currencies" | "targets">;

function decodeError(column: string): Error {
  return new Error(`A coupon row has an unexpected value in ${column}`);
}

function text(row: TransactionReadRow, column: string): string {
  const value = row[column];
  if (typeof value !== "string") throw decodeError(column);
  return value;
}

function flag(row: TransactionReadRow, column: string): boolean {
  const value = row[column];
  if (typeof value !== "boolean") throw decodeError(column);
  return value;
}

/** An integer column (`int4` as a number, `bigint` and `::text` casts as a decimal string) or `null`. */
function integerOrNull(row: TransactionReadRow, column: string): number | null {
  const value = row[column];
  if (value === null) return null;
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^-?\d+$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isSafeInteger(parsed)) throw decodeError(column);
  return parsed;
}

function integer(row: TransactionReadRow, column: string): number {
  const value = integerOrNull(row, column);
  if (value === null) throw decodeError(column);
  return value;
}

function instantOrNull(row: TransactionReadRow, column: string): Date | null {
  const milliseconds = integerOrNull(row, column);
  return milliseconds === null ? null : new Date(milliseconds);
}

function member<T extends string>(
  allowed: readonly T[],
  row: TransactionReadRow,
  column: string,
): T {
  const value = text(row, column);
  if (!(allowed as readonly string[]).includes(value)) throw decodeError(column);
  return value as T;
}

function parentOf(row: TransactionReadRow): CouponParent {
  return {
    id: text(row, "id"),
    code: text(row, "code"),
    type: member<CouponType>(COUPON_TYPES, row, "type"),
    basisPoints: integerOrNull(row, "basis_points"),
    scope: member<CouponScope>(COUPON_SCOPES, row, "scope"),
    allowSaleItems: flag(row, "allow_sale_items"),
    active: flag(row, "active"),
    startsAt: instantOrNull(row, "starts_at_ms"),
    endsAt: instantOrNull(row, "ends_at_ms"),
    totalLimit: integerOrNull(row, "total_limit"),
    perCustomerLimit: integerOrNull(row, "per_customer_limit"),
    revision: integer(row, "revision"),
    deleted: flag(row, "deleted"),
  };
}

function singleParent(rows: readonly TransactionReadRow[]): CouponParent | undefined {
  if (rows.length > 1) throw new Error("A coupon code matched more than one row");
  const [row] = rows;
  return row === undefined ? undefined : parentOf(row);
}

/**
 * The definition's fair key (shared, `couponLockKey`), then its row WITH a SHARE row lock (`FOR SHARE`), both held until
 * the caller's transaction ends: the placement takes them before it reads the clock, the children and the host's use counts (plan 6.1 steps 3 to 5). An admin
 * edit locks the row `FOR UPDATE`, so an edit waits for the placements that read the definition and they wait for it: a
 * placement is priced with one committed revision. Placements of the same code do not wait for each other here (a popular
 * code without limits would otherwise queue every checkout on one row); the use limit is serialized by the host's own use
 * lock, taken after this one. No lock upgrade: the placement never writes the row.
 */
export async function lockCouponByCode(
  read: TransactionReadPort,
  code: string,
): Promise<CouponParent | undefined> {
  // The fair key first (shared): an admin write waiting for it exclusively holds back this placement, never the reverse.
  await read.query`select pg_advisory_xact_lock_shared(hashtextextended(${couponLockKey(code)}, 0))`;
  return singleParent(
    await read.query`
      select id::text as id, code, type, basis_points, scope, allow_sale_items, active,
             ceil(extract(epoch from starts_at) * 1000)::bigint::text as starts_at_ms,
             ceil(extract(epoch from ends_at) * 1000)::bigint::text as ends_at_ms,
             total_limit, per_customer_limit, revision, deleted_at is not null as deleted
        from coupon where code = ${code} for share`,
  );
}

/** The same row WITHOUT a lock, for a preview (cart, shipping options, the cart apply): a preview never waits. */
export async function findCouponByCode(
  read: TransactionReadPort,
  code: string,
): Promise<CouponParent | undefined> {
  return singleParent(
    await read.query`
      select id::text as id, code, type, basis_points, scope, allow_sale_items, active,
             ceil(extract(epoch from starts_at) * 1000)::bigint::text as starts_at_ms,
             ceil(extract(epoch from ends_at) * 1000)::bigint::text as ends_at_ms,
             total_limit, per_customer_limit, revision, deleted_at is not null as deleted
        from coupon where code = ${code}`,
  );
}

async function currenciesOf(
  read: TransactionReadPort,
  couponId: string,
): Promise<CouponCurrencyTerms[]> {
  const rows = await read.query`
    select currency, fixed_amount::text as fixed_amount, minimum_subtotal::text as minimum_subtotal
      from coupon_currency where coupon_id = ${couponId}::uuid order by currency`;
  return rows.map((row) => ({
    currency: text(row, "currency"),
    fixedAmount: integerOrNull(row, "fixed_amount"),
    minimumSubtotal: integerOrNull(row, "minimum_subtotal"),
  }));
}

async function targetsOf(
  read: TransactionReadPort,
  couponId: string,
  scope: CouponScope,
): Promise<string[]> {
  // One literal statement per table: the port takes template literals only, never a table name as text.
  let rows: readonly TransactionReadRow[];
  switch (scope) {
    case "order":
      return [];
    case "category":
      rows = await read.query`
        select category_id::text as target_id from coupon_category
         where coupon_id = ${couponId}::uuid order by category_id`;
      break;
    case "product":
      rows = await read.query`
        select product_id::text as target_id from coupon_product
         where coupon_id = ${couponId}::uuid order by product_id`;
      break;
    case "variant":
      rows = await read.query`
        select variant_id::text as target_id from coupon_variant
         where coupon_id = ${couponId}::uuid order by variant_id`;
      break;
  }
  return rows.map((row) => text(row, "target_id"));
}

/** The whole definition: the parent (read or locked by the caller first) plus its currency and target rows. */
export async function withChildren(
  read: TransactionReadPort,
  parent: CouponParent,
): Promise<CouponDefinition> {
  return {
    ...parent,
    currencies: await currenciesOf(read, parent.id),
    targets: await targetsOf(read, parent.id, parent.scope),
  };
}
