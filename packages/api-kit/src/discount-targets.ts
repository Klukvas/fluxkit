/*
 * Catalog targets of discount definitions (discounts plan 3 "Targets", 6.1 step 3 and 7; `docs/contracts/README.md`,
 * "Pricing extension points"). A feature stores target UUIDs without a catalog foreign key; it checks them against the
 * catalog when an admin writes a definition (`DISCOUNT_ADMIN_WRITES`, `lockTargets`), and marks the removed ones through
 * this port when it reads one. The feature never reads `category`, `product` or `variant` itself.
 */

/** `@Inject(DISCOUNT_TARGETS) targets: DiscountTargetsPort`. Provided by the API's pricing module (global). */
export const DISCOUNT_TARGETS = Symbol("DISCOUNT_TARGETS");

/** What a target UUID names: a category (with its descendants), a product (with its variants) or one variant. */
export type DiscountTargetKind = "category" | "product" | "variant";

/** At most this many ids per `lockTargets` call of an admin write scope (a definition has at most 100 targets, plan 7). */
export const DISCOUNT_TARGETS_LOCK_MAX = 100;

/** At most this many ids per `findExisting` call (one admin list page of definitions). */
export const DISCOUNT_TARGETS_FIND_MAX = 10_000;

/**
 * Which of the ids exist. Answers are the existing ids in lower case, sorted, without duplicates; an id not in the answer
 * does not exist (removed, or never existed). Malformed input (an id that is not a UUID, an unknown kind, too many ids)
 * rejects with a `RangeError` before any statement.
 */
export interface DiscountTargetsPort {
  /** A plain read on the API's pool, no lock: for marking removed targets when a definition is shown. */
  findExisting(kind: DiscountTargetKind, ids: readonly string[]): Promise<readonly string[]>;
}
