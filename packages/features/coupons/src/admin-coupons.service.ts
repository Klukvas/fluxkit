import { Inject, Injectable } from "@nestjs/common";
import {
  DISCOUNT_ADMIN_WRITES,
  DISCOUNT_TARGETS,
  type DiscountAdminWriteScope,
  type DiscountAdminWritesPort,
  type DiscountTargetsPort,
  type FieldError,
} from "@fluxkit/api-kit";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  codeTaken,
  couponDeleted,
  couponNotFound,
  COUPON_CODE_CONSTRAINT,
  immutableField,
  isUniqueViolation,
  limitBelowUses,
  revisionStale,
} from "./admin-problems.js";
import { adminCoupon, type AdminCoupon, type Paged } from "./admin-responses.js";
import type { CreateCouponBody, ListCouponsQuery, UpdateCouponBody } from "./admin-schemas.js";
import {
  definitionOf,
  limitErrors,
  lowersALimit,
  missingTargetErrors,
  termsErrors,
  termsOfCreate,
  targetFormatErrors,
  termsOfUpdate,
  updateShapeErrors,
} from "./admin-terms.js";
import { COUPONS_SOURCE } from "./candidate.js";
import { normalizeCouponCode } from "./code.js";
import { suggestCouponCode } from "./code-suggestion.js";
import { CouponRepository, type CouponChildren } from "./coupon.repository.js";
import type { CouponDefinition, CouponScope, CouponTerms } from "./definition.js";
import { validationFailed } from "./problems.js";
import type { CouponRow } from "./schema.js";

/** The deepest list offset, as the blog's admin list. */
const MAX_OFFSET = 10_000;

/** A generated code that is already taken (a 2^-80 chance per try) is generated again, at most this often. */
const SUGGESTION_ATTEMPTS = 5;

function assertValid(errors: readonly FieldError[]): void {
  if (errors.length > 0) throw validationFailed(errors);
}

/** The host's transaction of one admin write, as the feature's own database handle (ADR 0049). */
function databaseOf(scope: DiscountAdminWriteScope): NodePgDatabase {
  return scope.database as NodePgDatabase;
}

/**
 * The coupon definitions of the admin (discounts plan 6.2, 7 and 9). Every write is ONE host transaction
 * (`DISCOUNT_ADMIN_WRITES`, PR 3 decision (e)) with the plan's lock order: the catalog targets through the scope
 * (`lockTargets`: category tree shared, product and variant rows `FOR SHARE`), then the coupon's fair key exclusive
 * (`couponLockKey`, which a placement takes shared first) and the coupon row `FOR UPDATE`, so an edit and a placement wait
 * for each other and a stream of placements cannot starve an edit (C2 review M1). Every write is checked with the definition rules
 * the adjuster re-checks; a limit is never lowered below the uses counted so far (the scope's `limitFacts`, read in the
 * same transaction while the row lock is held). Codes and types never change; a deleted coupon keeps its code reserved
 * for ever. No audit or domain event (like the catalog and banner writes).
 */
@Injectable()
export class AdminCouponsService {
  constructor(
    private readonly coupons: CouponRepository,
    @Inject(DISCOUNT_ADMIN_WRITES) private readonly writes: DiscountAdminWritesPort,
    @Inject(DISCOUNT_TARGETS) private readonly catalog: DiscountTargetsPort,
  ) {}

  async list(query: ListCouponsQuery): Promise<Paged<AdminCoupon>> {
    const offset = (query.page - 1) * query.limit;
    if (offset > MAX_OFFSET) {
      throw validationFailed([
        { path: "page", code: "too_big", message: "The page lies past the 10 000th coupon." },
      ]);
    }
    const { rows, total } = await this.coupons.page(query, { limit: query.limit, offset });
    return {
      items: await this.describe(rows),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async get(id: string): Promise<AdminCoupon> {
    const row = await this.coupons.find(id);
    if (row === undefined) throw couponNotFound();
    const [described] = await this.describe([row]);
    if (described === undefined) throw new Error("A described coupon went missing");
    return described;
  }

  async create(body: CreateCouponBody): Promise<AdminCoupon> {
    const code = normalizeCouponCode(body.code);
    if (code === null) {
      throw validationFailed([
        {
          path: "code",
          code: "invalid_format",
          message: "3 to 32 letters A to Z, digits, `-` and `_`, starting with a letter or digit.",
        },
      ]);
    }
    const terms = termsOfCreate(body, code);
    assertValid(termsErrors(terms));
    let created: CouponRow;
    try {
      created = await this.writes.run(async (scope) => {
        await this.checkTargets(scope, terms.scope, terms.targets);
        return this.coupons.create(databaseOf(scope), terms);
      });
    } catch (error) {
      if (isUniqueViolation(error, COUPON_CODE_CONSTRAINT)) throw codeTaken();
      throw error;
    }
    return this.get(created.id);
  }

  async update(id: string, body: UpdateCouponBody): Promise<AdminCoupon> {
    // The scope the targets belong to, for the target locks that come before the coupon's row lock. A concurrent edit of
    // the scope bumps the revision, which the check under the lock refuses.
    assertValid(targetFormatErrors(body.targets ?? []));
    const before = await this.coupons.find(id);
    if (before === undefined) throw couponNotFound();
    await this.writes.run(async (writeScope) => {
      const tx = databaseOf(writeScope);
      const scope = body.scope ?? (before.scope as CouponScope);
      const existingTargets =
        body.targets === undefined || scope === "order"
          ? undefined
          : await writeScope.lockTargets(scope, body.targets);
      await this.coupons.lockKey(tx, before.code);
      const row = await this.coupons.lock(tx, id);
      if (row === undefined) throw couponNotFound();
      if (row.deletedAt !== null) throw couponDeleted();
      if (row.revision !== body.revision) throw revisionStale();
      // The targets were locked for the scope read before the lock; a scope changed since is a stale edit.
      if (body.scope === undefined && row.scope !== before.scope) throw revisionStale();
      if (body.code !== undefined && normalizeCouponCode(body.code) !== row.code) {
        throw immutableField("code");
      }
      if (body.type !== undefined && body.type !== row.type) throw immutableField("type");
      const stored = definitionOf(row, await this.childrenOne(tx, row.id));
      assertValid(updateShapeErrors(stored, body));
      const next = termsOfUpdate(stored, body);
      assertValid(termsErrors(next));
      if (existingTargets !== undefined) {
        assertValid(missingTargetErrors(next.targets, existingTargets));
      }
      await this.checkLimits(writeScope, stored, next);
      await this.coupons.update(tx, id, next);
      if (
        body.targets !== undefined ||
        body.currencies !== undefined ||
        next.scope !== stored.scope
      ) {
        await this.coupons.replaceChildren(tx, id, next.scope, next);
      }
    });
    return this.get(id);
  }

  /** Soft delete, idempotent: a deleted coupon answers the same; the code stays reserved (plan 3, 7). */
  async delete(id: string): Promise<void> {
    const before = await this.coupons.find(id);
    if (before === undefined) throw couponNotFound();
    await this.writes.run(async (scope) => {
      const tx = databaseOf(scope);
      await this.coupons.lockKey(tx, before.code);
      const row = await this.coupons.lock(tx, id);
      if (row === undefined) throw couponNotFound();
      if (row.deletedAt !== null) return;
      await this.coupons.softDelete(tx, id);
    });
  }

  /** One random code that no coupon uses now (not reserved: a create with it may still lose a race, `409`). */
  async suggestCode(): Promise<{ code: string }> {
    for (let attempt = 0; attempt < SUGGESTION_ATTEMPTS; attempt += 1) {
      const code = suggestCouponCode();
      if (!(await this.coupons.codeExists(code))) return { code };
    }
    throw new Error("Every generated coupon code was already taken");
  }

  /** Every target must exist in the catalog now, checked with the host's locks held until the commit. */
  private async checkTargets(
    writeScope: DiscountAdminWriteScope,
    scope: CouponScope,
    targets: readonly string[],
  ): Promise<void> {
    if (scope === "order" || targets.length === 0) return;
    const existing = await writeScope.lockTargets(scope, targets);
    assertValid(missingTargetErrors(targets, existing));
  }

  /** Plan 6.2: read the use facts only when a limit is set or lowered, while the caller holds the row lock. */
  private async checkLimits(
    writeScope: DiscountAdminWriteScope,
    stored: CouponDefinition,
    next: CouponTerms,
  ): Promise<void> {
    if (!lowersALimit(stored, next)) return;
    const facts = await writeScope.limitFacts(COUPONS_SOURCE, stored.id);
    const errors = limitErrors(next, facts);
    if (errors.length > 0) throw limitBelowUses(errors);
  }

  private async childrenOne(tx: NodePgDatabase, id: string): Promise<CouponChildren> {
    const children = (await this.coupons.childrenOf([id], tx)).get(id);
    if (children === undefined) throw new Error("A coupon's children went missing");
    return children;
  }

  /** Rows with their children and the removed-target marks (one catalog read per target kind). */
  private async describe(rows: readonly CouponRow[]): Promise<AdminCoupon[]> {
    const children = await this.coupons.childrenOf(rows.map((row) => row.id));
    const definitions = rows.map((row) => {
      const own = children.get(row.id);
      if (own === undefined) throw new Error("A coupon's children went missing");
      return { row, definition: definitionOf(row, own) };
    });
    const existing = new Set<string>();
    for (const kind of ["category", "product", "variant"] as const) {
      const ids = definitions.flatMap(({ definition }) =>
        definition.scope === kind ? definition.targets : [],
      );
      if (ids.length > 0) {
        for (const id of await this.catalog.findExisting(kind, ids)) existing.add(id);
      }
    }
    return definitions.map(({ row, definition }) => adminCoupon(row, definition, existing));
  }
}
