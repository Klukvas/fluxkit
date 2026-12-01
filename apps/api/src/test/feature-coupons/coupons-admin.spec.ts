import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../app.js";
import { requireTestDatabaseUrl } from "../env.js";
import { FakeClock } from "../fake-clock.js";
import { http, type HttpResult } from "../http.js";
import { ensureMigrated } from "../migrate.js";
import {
  insertCustomerRow,
  insertDiscountedOrder,
  insertVariantRows,
} from "../order-discount-rows.js";
import { COUPONS_MIGRATIONS, CouponCategories, couponCode } from "./coupons-world.js";

const START = new Date("2045-07-01T08:00:00.000Z");
const BASE = "/admin/coupons";

interface AdminCouponBody {
  id: string;
  code: string;
  type: string;
  scope: string;
  active: boolean;
  revision: number;
  deleted: boolean;
  targets: { id: string; removed: boolean }[];
  currencies: unknown[];
  [key: string]: unknown;
}

interface ProblemBody {
  code: string;
  rule?: string;
  field?: string;
  constraint?: string;
  errors?: { path: string; code: string }[];
}

/**
 * Discounts plan 9 and 15 (owner answer 3A) through the real API with the coupons feature on: the admin routes, their
 * permissions enforced by the API's guard (owner and manager write with `discounts.manage`, the viewer reads nothing:
 * it lacks `orders.read`), CSRF on writes, validation, targets checked against the catalog, revision conflicts, use
 * limits that cannot go below counted uses, soft deletion that keeps the code reserved, the code suggestion, and the
 * feature off (every route 404). The edit-vs-placement lock, the use list and the report with real placements:
 * `coupons-admin-history.spec.ts`.
 */
describe("the coupons admin routes in the API (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const categories = new CouponCategories(pool);
  const variantRows: { productId: string; variantIds: string[] }[] = [];
  const customerIds: string[] = [];
  let owner: RunningApp;
  let manager: RunningApp;
  let viewer: RunningApp;
  let off: RunningApp;

  const call = <T = AdminCouponBody>(
    app: RunningApp,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    csrf = true,
  ): Promise<HttpResult<T>> =>
    http<T>(app.baseUrl, method, path, { ...(body === undefined ? {} : { body }), csrf });

  async function create(body: Record<string, unknown> = {}, app = owner): Promise<AdminCouponBody> {
    const result = await call(app, "POST", BASE, {
      code: couponCode("A"),
      type: "percentage",
      basisPoints: 1000,
      scope: "order",
      ...body,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    return result.body;
  }

  async function variants(count: number): Promise<{ productId: string; variantIds: string[] }> {
    const rows = await insertVariantRows(pool, count);
    variantRows.push(rows);
    return rows;
  }

  async function storedCode(code: string): Promise<boolean> {
    const result = await pool.query("select 1 from coupon where code = $1", [code]);
    return result.rowCount === 1;
  }

  beforeAll(async () => {
    await ensureMigrated([COUPONS_MIGRATIONS]);
    owner = await startApp({ clock, enabledFeatures: ["coupons"] });
    manager = await startApp({
      clock,
      enabledFeatures: ["coupons"],
      adminPrincipal: { role: "manager" },
    });
    viewer = await startApp({
      clock,
      enabledFeatures: ["coupons"],
      adminPrincipal: { role: "viewer" },
    });
    off = await startApp({ clock });
  });
  beforeEach(() => {
    clock.advanceMinutes(1);
  });
  afterAll(async () => {
    for (const app of [owner, manager, viewer, off]) await app.app.close();
    for (const { productId, variantIds } of variantRows) {
      await pool.query("delete from variant where id = any($1::uuid[])", [variantIds]);
      const product = await pool.query<{ product_type_id: string }>(
        "delete from product where id = $1 returning product_type_id",
        [productId],
      );
      await pool.query("delete from product_type where id = $1", [
        product.rows[0]?.product_type_id,
      ]);
    }
    // Their orders stay (order history is never deleted); the customer link becomes NULL.
    await pool.query("delete from customer where id = any($1::uuid[])", [customerIds]);
    await categories.cleanup();
    await pool.end();
    await ensureMigrated();
  });

  describe("permissions (owner answer 3A) and CSRF, enforced by the API's guard", () => {
    const REPORT = `${BASE}/report?from=2045-01-01T00:00:00Z&to=2045-12-31T00:00:00Z`;

    it.each([
      ["owner", () => owner],
      ["manager", () => manager],
    ] as const)("%s: every read and write is allowed", async (_, app) => {
      const coupon = await create({}, app());
      expect((await call(app(), "GET", BASE)).status).toBe(200);
      expect((await call(app(), "GET", REPORT)).status).toBe(200);
      expect((await call(app(), "GET", `${BASE}/${coupon.id}`)).status).toBe(200);
      expect((await call(app(), "GET", `${BASE}/${coupon.id}/uses`)).status).toBe(200);
      expect((await call(app(), "POST", `${BASE}/code-suggestions`)).status).toBe(200);
      const patched = await call(app(), "PATCH", `${BASE}/${coupon.id}`, {
        revision: coupon.revision,
        active: true,
      });
      expect(patched.status, JSON.stringify(patched.body)).toBe(200);
      expect((await call(app(), "DELETE", `${BASE}/${coupon.id}`)).status).toBe(204);
    });

    it("viewer: refused on every route, reads included (no orders.read), and nothing changes", async () => {
      const coupon = await create();
      const code = couponCode("V");
      const refused = [
        await call(viewer, "GET", BASE),
        await call(viewer, "GET", REPORT),
        await call(viewer, "GET", `${BASE}/${coupon.id}`),
        await call(viewer, "GET", `${BASE}/${coupon.id}/uses`),
        await call(viewer, "POST", BASE, {
          code,
          type: "percentage",
          basisPoints: 1000,
          scope: "order",
        }),
        await call(viewer, "POST", `${BASE}/code-suggestions`),
        await call(viewer, "PATCH", `${BASE}/${coupon.id}`, { revision: 1, active: true }),
        await call(viewer, "DELETE", `${BASE}/${coupon.id}`),
      ];
      expect(refused.map((result) => result.status)).toEqual([
        403, 403, 403, 403, 403, 403, 403, 403,
      ]);
      expect(refused[0]?.body).toMatchObject({ code: "forbidden" });
      expect(await storedCode(code)).toBe(false);
      expect((await call(owner, "GET", `${BASE}/${coupon.id}`)).body).toMatchObject({
        active: false,
        deleted: false,
        revision: 1,
      });
    });

    it("every write needs the CSRF header (403 without it, nothing changes)", async () => {
      const coupon = await create();
      const code = couponCode("C");
      const refused = [
        await call(
          owner,
          "POST",
          BASE,
          { code, type: "percentage", basisPoints: 1000, scope: "order" },
          false,
        ),
        await call(owner, "POST", `${BASE}/code-suggestions`, undefined, false),
        await call(owner, "PATCH", `${BASE}/${coupon.id}`, { revision: 1, active: true }, false),
        await call(owner, "DELETE", `${BASE}/${coupon.id}`, undefined, false),
      ];
      expect(refused.map((result) => result.status)).toEqual([403, 403, 403, 403]);
      expect(await storedCode(code)).toBe(false);
      expect((await call(owner, "GET", `${BASE}/${coupon.id}`)).body).toMatchObject({
        active: false,
        deleted: false,
        revision: 1,
      });
    });

    it("answer no-store", async () => {
      const result = await call(owner, "GET", BASE);
      expect(result.headers.get("cache-control")).toContain("no-store");
    });
  });

  it("feature off: every admin coupon route is 404, like an unknown path", async () => {
    const id = randomUUID();
    const answers = [
      await call(off, "GET", BASE),
      await call(off, "GET", `${BASE}/report?from=2045-01-01T00:00:00Z&to=2045-02-01T00:00:00Z`),
      await call(off, "GET", `${BASE}/${id}`),
      await call(off, "GET", `${BASE}/${id}/uses`),
      await call(off, "POST", BASE, {
        code: "OFFCODE",
        type: "percentage",
        basisPoints: 1,
        scope: "order",
      }),
      await call(off, "POST", `${BASE}/code-suggestions`),
      await call(off, "PATCH", `${BASE}/${id}`, { revision: 1 }),
      await call(off, "DELETE", `${BASE}/${id}`),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([
      404, 404, 404, 404, 404, 404, 404, 404,
    ]);
  });

  describe("create", () => {
    it("normalizes the code, is always inactive, answers 201 with Location", async () => {
      const raw = ` ${couponCode("n").toLowerCase()} `;
      const result = await call(owner, "POST", BASE, {
        code: raw,
        type: "fixed",
        scope: "order",
        currencies: [{ currency: "UAH", fixedAmount: 5000, minimumSubtotal: 20_000 }],
        startsAt: "2045-08-01T00:00:00+03:00",
        totalLimit: 100,
      });
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      expect(result.headers.get("location")).toBe(`${BASE}/${result.body.id}`);
      expect(result.body).toMatchObject({
        code: raw.trim().toUpperCase(),
        type: "fixed",
        basisPoints: null,
        scope: "order",
        targets: [],
        allowSaleItems: false,
        active: false,
        startsAt: "2045-07-31T21:00:00.000Z",
        endsAt: null,
        totalLimit: 100,
        perCustomerLimit: null,
        currencies: [{ currency: "UAH", fixedAmount: 5000, minimumSubtotal: 20_000 }],
        revision: 1,
        deleted: false,
        deletedAt: null,
      });
    });

    it.each([
      ["a code outside the pattern", { code: "ab" }, "code", "invalid_format"],
      ["a Unicode code", { code: "SPRİNG" }, "code", "invalid_format"],
      ["active on create", { active: true }, "active", "unknown_field"],
      ["an unknown type", { type: "gift" }, "type", "invalid_value"],
      ["basis points above 10 000", { basisPoints: 10_001 }, "basisPoints", "basis_points_range"],
      ["a fraction of a basis point", { basisPoints: 10.5 }, "basisPoints", "invalid_type"],
      [
        "a fixed code without currencies",
        { type: "fixed", basisPoints: null },
        "currencies",
        "fixed_currency_required",
      ],
      [
        "free shipping on a product scope",
        { type: "free_shipping", basisPoints: null, scope: "product", targets: [randomUUID()] },
        "scope",
        "free_shipping_order_scope",
      ],
      ["targets on the order scope", { targets: [randomUUID()] }, "targets", "targets_forbidden"],
      ["a target scope without targets", { scope: "variant" }, "targets", "targets_required"],
      [
        "a target that is not a UUID",
        { scope: "variant", targets: ["x"] },
        "targets.0",
        "target_format",
      ],
      [
        "dates out of order",
        { startsAt: "2045-09-01T00:00:00Z", endsAt: "2045-08-01T00:00:00Z" },
        "endsAt",
        "dates_order",
      ],
      ["a zero limit", { totalLimit: 0 }, "totalLimit", "limit_range"],
      [
        "an unknown currency",
        { currencies: [{ currency: "XYZ", minimumSubtotal: 0 }] },
        "currencies.0.currency",
        "currency_unknown",
      ],
      [
        "a fixed amount on a percentage",
        { currencies: [{ currency: "UAH", fixedAmount: 1 }] },
        "currencies.0.fixedAmount",
        "fixed_amount_forbidden",
      ],
    ] as const)("400 validation_failed for %s", async (_, change, path, code) => {
      const result = await call<ProblemBody>(owner, "POST", BASE, {
        code: couponCode("X"),
        type: "percentage",
        basisPoints: 1000,
        scope: "order",
        ...change,
      });
      expect(result.status, JSON.stringify(result.body)).toBe(400);
      expect(result.body.code).toBe("validation_failed");
      expect(result.body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path, code })]),
      );
    });

    it("a taken code is 409 conflict at code, also when its coupon was deleted (reserved for ever)", async () => {
      const first = await create();
      const again = await call<ProblemBody>(owner, "POST", BASE, {
        code: first.code.toLowerCase(),
        type: "percentage",
        basisPoints: 500,
        scope: "order",
      });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({
        code: "conflict",
        field: "code",
        constraint: "coupon_code_key",
      });
      expect((await call(owner, "DELETE", `${BASE}/${first.id}`)).status).toBe(204);
      const afterDelete = await call<ProblemBody>(owner, "POST", BASE, {
        code: first.code,
        type: "percentage",
        basisPoints: 500,
        scope: "order",
      });
      expect(afterDelete.status).toBe(409);
      expect(afterDelete.body).toMatchObject({ code: "conflict", field: "code" });
    });
  });

  describe("targets against the catalog", () => {
    it("a target the catalog does not have is 400 target_not_found at its index; nothing is stored", async () => {
      const { variantIds } = await variants(1);
      const code = couponCode("T");
      const missing = randomUUID();
      const result = await call<ProblemBody>(owner, "POST", BASE, {
        code,
        type: "percentage",
        basisPoints: 1000,
        scope: "variant",
        targets: [variantIds[0], missing],
      });
      expect(result.status).toBe(400);
      expect(result.body.errors).toEqual([
        expect.objectContaining({ path: "targets.1", code: "target_not_found" }),
      ]);
      expect(await storedCode(code)).toBe(false);
      // The kinds never mix: a product id is no variant.
      const { productId } = await variants(1);
      const mixed = await call<ProblemBody>(owner, "POST", BASE, {
        code,
        type: "percentage",
        basisPoints: 1000,
        scope: "variant",
        targets: [productId],
      });
      expect(mixed.body.errors).toEqual([
        expect.objectContaining({ path: "targets.0", code: "target_not_found" }),
      ]);
    });

    it("existing targets are stored; a target deleted from the catalog later is marked removed on read", async () => {
      const parent = await categories.create();
      const child = await categories.create(parent);
      const byCategory = await create({
        scope: "category",
        targets: [parent, child.toUpperCase()],
      });
      expect(byCategory.targets).toEqual(
        [parent, child].sort().map((id) => ({ id, removed: false })),
      );
      const { variantIds } = await variants(2);
      const [kept = "", dropped = ""] = variantIds;
      const byVariant = await create({ scope: "variant", targets: [kept, dropped] });
      // The catalog deletes a target freely (no foreign key); the coupon keeps the UUID as a tombstone.
      await pool.query("delete from variant where id = $1", [dropped]);
      const read = await call(owner, "GET", `${BASE}/${byVariant.id}`);
      expect(read.body.targets).toEqual([
        { id: kept, removed: false },
        { id: dropped, removed: true },
      ]);
      const listed = await call<{ items: AdminCouponBody[] }>(owner, "GET", `${BASE}?limit=100`);
      expect(listed.body.items.find((item) => item.id === byVariant.id)?.targets).toEqual(
        read.body.targets,
      );
      // An edit of the targets must name existing rows only: the removed one is refused, the kept one is fine.
      const refused = await call<ProblemBody>(owner, "PATCH", `${BASE}/${byVariant.id}`, {
        revision: byVariant.revision,
        targets: [kept, dropped],
      });
      expect(refused.body.errors).toEqual([
        expect.objectContaining({ path: "targets.1", code: "target_not_found" }),
      ]);
      const replaced = await call(owner, "PATCH", `${BASE}/${byVariant.id}`, {
        revision: byVariant.revision,
        targets: [kept],
      });
      expect(replaced.status).toBe(200);
      expect(replaced.body.targets).toEqual([{ id: kept, removed: false }]);
    });
  });

  describe("PATCH: revision, immutable fields, activation", () => {
    it("requires the revision; a stale one is 409 coupon_revision_stale and changes nothing", async () => {
      const coupon = await create();
      const missing = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        active: true,
      });
      expect(missing.status).toBe(400);
      expect(missing.body.errors).toEqual([
        expect.objectContaining({ path: "revision", code: "required" }),
      ]);
      const first = await call(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        basisPoints: 1500,
      });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ revision: 2, basisPoints: 1500 });
      const stale = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        basisPoints: 2000,
      });
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({ code: "rule_violation", rule: "coupon_revision_stale" });
      expect((await call(owner, "GET", `${BASE}/${coupon.id}`)).body).toMatchObject({
        revision: 2,
        basisPoints: 1500,
      });
    });

    it("code and type never change (409); sending the stored ones is fine", async () => {
      const coupon = await create();
      const code = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        code: couponCode("Z"),
      });
      expect(code.status).toBe(409);
      expect(code.body).toMatchObject({
        rule: "coupon_code_immutable",
        errors: [{ path: "code", code: "immutable" }],
      });
      const type = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        type: "free_shipping",
      });
      expect(type.body).toMatchObject({ rule: "coupon_type_immutable" });
      const same = await call(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        code: coupon.code.toLowerCase(),
        type: coupon.type,
        allowSaleItems: true,
      });
      expect(same.status, JSON.stringify(same.body)).toBe(200);
      expect(same.body).toMatchObject({ code: coupon.code, allowSaleItems: true, revision: 2 });
    });

    it("activation and deactivation are explicit PATCHes, each a new revision", async () => {
      const coupon = await create();
      const on = await call(owner, "PATCH", `${BASE}/${coupon.id}`, { revision: 1, active: true });
      expect(on.body).toMatchObject({ active: true, revision: 2 });
      const listed = await call<{ items: AdminCouponBody[] }>(
        owner,
        "GET",
        `${BASE}?active=true&limit=100`,
      );
      expect(listed.body.items.map((item) => item.id)).toContain(coupon.id);
      const offAgain = await call(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 2,
        active: false,
      });
      expect(offAgain.body).toMatchObject({ active: false, revision: 3 });
    });

    it("a scope change needs the new targets; a whole-order code becomes a variant code with them", async () => {
      const coupon = await create();
      const missing = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        scope: "variant",
      });
      expect(missing.status).toBe(400);
      expect(missing.body.errors).toEqual([
        expect.objectContaining({ path: "targets", code: "required" }),
      ]);
      const { variantIds } = await variants(1);
      const changed = await call(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        scope: "variant",
        targets: variantIds,
      });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      expect(changed.body).toMatchObject({
        scope: "variant",
        targets: [{ id: variantIds[0], removed: false }],
      });
    });

    it("an unknown id is 404, a malformed one 400", async () => {
      expect((await call(owner, "PATCH", `${BASE}/${randomUUID()}`, { revision: 1 })).status).toBe(
        404,
      );
      expect((await call(owner, "GET", `${BASE}/${randomUUID()}`)).status).toBe(404);
      const bad = await call<ProblemBody>(owner, "GET", `${BASE}/not-an-id`);
      expect(bad.status).toBe(400);
      expect(bad.body.errors).toEqual([expect.objectContaining({ path: "id" })]);
    });
  });

  describe("use limits cannot go below the counted uses (plan 6.2)", () => {
    /** `count` uses of the coupon, by `customers` (each customer gets count / customers orders; committed history). */
    async function uses(couponId: string, count: number, customers: number): Promise<void> {
      const ids: string[] = [];
      for (let index = 0; index < customers; index += 1) ids.push(await insertCustomerRow(pool));
      customerIds.push(...ids);
      for (let index = 0; index < count; index += 1) {
        await insertDiscountedOrder(pool, {
          source: "coupons",
          sourceId: couponId,
          customerId: ids[index % customers] ?? null,
        });
      }
      // A released use (an unpaid cancellation) never counts.
      await insertDiscountedOrder(pool, {
        source: "coupons",
        sourceId: couponId,
        customerId: ids[0] ?? null,
        status: "cancelled",
      });
    }

    it("four uses by four customers: total 3 refused, total 4 and per-customer 1 accepted", async () => {
      const coupon = await create();
      await uses(coupon.id, 4, 4);
      const below = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        totalLimit: 3,
      });
      expect(below.status).toBe(409);
      expect(below.body).toMatchObject({
        code: "rule_violation",
        rule: "coupon_limit_below_uses",
        errors: [{ path: "totalLimit", code: "below_uses" }],
      });
      const fine = await call(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        totalLimit: 4,
        perCustomerLimit: 1,
      });
      expect(fine.status, JSON.stringify(fine.body)).toBe(200);
      expect(fine.body).toMatchObject({ totalLimit: 4, perCustomerLimit: 1, revision: 2 });
    });

    it("four uses by one customer: per-customer 3 refused, 4 accepted; total 1 refused at the same time", async () => {
      const coupon = await create();
      await uses(coupon.id, 4, 1);
      const below = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        totalLimit: 1,
        perCustomerLimit: 3,
      });
      expect(below.status).toBe(409);
      expect(below.body.errors?.map((error) => [error.path, error.code])).toEqual([
        ["totalLimit", "below_uses"],
        ["perCustomerLimit", "below_uses"],
      ]);
      const fine = await call(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 1,
        perCustomerLimit: 4,
      });
      expect(fine.status).toBe(200);
      expect(fine.body).toMatchObject({ perCustomerLimit: 4, revision: 2 });
    });
  });

  describe("soft delete", () => {
    it("204, idempotent; inactive, children gone, listed only with deleted=true; a deleted coupon cannot be edited", async () => {
      const { variantIds } = await variants(1);
      const coupon = await create({
        scope: "variant",
        targets: variantIds,
        currencies: [{ currency: "UAH", minimumSubtotal: 100 }],
      });
      await call(owner, "PATCH", `${BASE}/${coupon.id}`, { revision: 1, active: true });
      expect((await call(owner, "DELETE", `${BASE}/${coupon.id}`)).status).toBe(204);
      expect((await call(owner, "DELETE", `${BASE}/${coupon.id}`)).status).toBe(204);
      const read = await call(owner, "GET", `${BASE}/${coupon.id}`);
      expect(read.body).toMatchObject({
        active: false,
        deleted: true,
        targets: [],
        currencies: [],
        revision: 3,
      });
      expect(read.body.deletedAt).toEqual(expect.any(String));
      const live = await call<{ items: AdminCouponBody[] }>(owner, "GET", `${BASE}?limit=100`);
      expect(live.body.items.map((item) => item.id)).not.toContain(coupon.id);
      const deleted = await call<{ items: AdminCouponBody[] }>(
        owner,
        "GET",
        `${BASE}?deleted=true&limit=100`,
      );
      expect(deleted.body.items.map((item) => item.id)).toContain(coupon.id);
      const edit = await call<ProblemBody>(owner, "PATCH", `${BASE}/${coupon.id}`, {
        revision: 3,
        active: true,
      });
      expect(edit.status).toBe(409);
      expect(edit.body).toMatchObject({ rule: "coupon_deleted" });
      expect((await call(owner, "DELETE", `${BASE}/${randomUUID()}`)).status).toBe(404);
    });
  });

  describe("list", () => {
    it("newest change first, filtered by type, bounded pages", async () => {
      const older = await create();
      const newer = await create({ type: "free_shipping", basisPoints: null });
      const page = await call<{
        items: AdminCouponBody[];
        total: number;
        page: number;
        limit: number;
      }>(owner, "GET", `${BASE}?type=free_shipping&limit=100`);
      expect(page.body.items.every((item) => item.type === "free_shipping")).toBe(true);
      expect(page.body.items.map((item) => item.id)).toContain(newer.id);
      expect(page.body.items.map((item) => item.id)).not.toContain(older.id);
      const all = await call<{ items: AdminCouponBody[] }>(owner, "GET", `${BASE}?limit=100`);
      const ids = all.body.items.map((item) => item.id);
      expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
      for (const query of ["limit=101", "page=0", "page=502&limit=20", "type=gift", "extra=1"]) {
        expect((await call(owner, "GET", `${BASE}?${query}`)).status, query).toBe(400);
      }
    });
  });

  describe("code suggestion", () => {
    it("one random 16-character base32 code that is not stored", async () => {
      const codes = new Set<string>();
      for (let index = 0; index < 5; index += 1) {
        const result = await call<{ code: string }>(owner, "POST", `${BASE}/code-suggestions`);
        expect(result.status).toBe(200);
        expect(result.body.code).toMatch(/^[A-Z2-7]{16}$/);
        expect(await storedCode(result.body.code)).toBe(false);
        codes.add(result.body.code);
      }
      expect(codes.size).toBe(5);
      expect((await call(owner, "POST", `${BASE}/code-suggestions`, { count: 10 })).status).toBe(
        400,
      );
    });
  });
});
