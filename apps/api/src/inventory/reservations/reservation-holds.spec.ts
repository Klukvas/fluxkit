import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { startApp, type RunningApp } from "../../test/app.js";
import { caller, createCatalogFixture, type CatalogFixture } from "../../test/catalog-fixtures.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { insertAdminUserRow, levelOf, ownerAuthenticator } from "../../test/inventory-fixtures.js";
import { ensureMigrated } from "../../test/migrate.js";
import { inTransaction, rolledBack } from "../../test/reservation-tx.js";
import { expectLevelInvariants, StockWorld } from "../../test/stock-world.js";
import { ReservationsRepository } from "./reservations.repository.js";
import { ReservationsService } from "./reservations.service.js";

const HOUR = 3_600_000;
const CENTURY = 100 * 365 * 24 * HOUR;
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

/**
 * The COD expiry hold (ADR 0063 §5): `reservation.expiry_held` is set and cleared only through `ReservationsService`
 * under the level -> reservation locks; the sweep skips a held reservation under its row lock (also from a stale
 * candidate page) and its candidate query leaves held rows out; leaving `active` (commit, release) clears the flag in the
 * same write (CHECK `expiry_held => active`). Real Postgres.
 */
describe("ReservationsService expiry holds (ADR 0063 §5; real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let running: RunningApp;
  let fx: CatalogFixture;
  let world: StockWorld;
  let service: ReservationsService;
  let repository: ReservationsRepository;
  let database: Database;
  let actorId = "";

  async function heldRow(id: string): Promise<{ status: string; expiry_held: boolean }> {
    const result = await pool.query<{ status: string; expiry_held: boolean }>(
      "select status, expiry_held from reservation where id = $1",
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("no reservation row");
    return row;
  }

  /** One active reservation of 1 unit of a fresh variant with 3 on hand, due at `expiresAt`. */
  async function reserved(expiresAt: Date, onHand = 3) {
    const stocked = await world.variant({ onHand });
    const result = await service.reserve({
      variantId: stocked.variantId,
      quantity: 1,
      expiresAt,
      reference: "ORD-HOLD",
    });
    if (!result.ok) throw new Error(`reserve refused: ${result.reason}`);
    return {
      ...stocked,
      reservationId: result.reservation.id,
      locationId: result.reservation.locationId,
    };
  }

  function hold(ids: string[]) {
    return inTransaction(database, (tx) => service.holdExpiryManyIn(tx, ids));
  }

  function clear(ids: string[]) {
    return inTransaction(database, (tx) => service.clearExpiryHoldManyIn(tx, ids));
  }

  beforeAll(async () => {
    await ensureMigrated();
    actorId = await insertAdminUserRow(pool);
    running = await startApp({ adminAuthenticator: ownerAuthenticator(actorId) });
    fx = await createCatalogFixture(caller(() => running.baseUrl));
    world = new StockWorld(
      caller(() => running.baseUrl),
      pool,
      fx,
    );
    service = running.app.get(ReservationsService, { strict: false });
    repository = running.app.get(ReservationsRepository, { strict: false });
    database = running.app.get<Database>(DRIZZLE, { strict: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await running.app.close();
    await fx.cleanup(pool);
    await pool.query("delete from admin_user where id = $1", [actorId]);
    await pool.end();
  });

  it("holds active reservations in the CALLER's transaction and answers one entry per id", async () => {
    const first = await reserved(new Date(Date.now() + HOUR));
    const undone = await rolledBack(database, (tx) =>
      service.holdExpiryManyIn(tx, [first.reservationId]),
    );
    expect(undone).toEqual([{ reservationId: first.reservationId, result: { ok: true } }]);
    expect((await heldRow(first.reservationId)).expiry_held).toBe(false);

    expect(await hold([first.reservationId, MISSING_ID])).toEqual([
      { reservationId: first.reservationId, result: { ok: true } },
      { reservationId: MISSING_ID, result: { ok: false, reason: "reservation_not_found" } },
    ]);
    expect(await heldRow(first.reservationId)).toEqual({ status: "active", expiry_held: true });
    // Holding again is the same answer, no error.
    expect(await hold([first.reservationId])).toEqual([
      { reservationId: first.reservationId, result: { ok: true } },
    ]);
  });

  it("refuses to hold a reservation that is no longer active (swept or released): nothing written", async () => {
    const swept = await reserved(new Date(Date.now() - HOUR));
    await service.expireDue(new Date());
    expect((await heldRow(swept.reservationId)).status).toBe("expired");
    expect(await hold([swept.reservationId])).toEqual([
      { reservationId: swept.reservationId, result: { ok: false, reason: "not_active" } },
    ]);
    expect(await heldRow(swept.reservationId)).toEqual({ status: "expired", expiry_held: false });
  });

  it("the sweep never expires a held reservation, however late it runs (a hold has no time limit), and does not even list it", async () => {
    const due = await reserved(new Date(Date.now() - HOUR));
    await hold([due.reservationId]);
    const listed = await repository.listDue(
      database,
      new Date(Date.now() + CENTURY),
      10_000,
      undefined,
    );
    expect(listed.map((row) => row.id)).not.toContain(due.reservationId);

    await service.expireDue(new Date(Date.now() + CENTURY), { limit: 10_000 });
    expect(await heldRow(due.reservationId)).toEqual({ status: "active", expiry_held: true });
    expect(await levelOf(pool, due.variantId, due.locationId)).toEqual({ on_hand: 3, reserved: 1 });
  });

  it("a stale candidate page (read before the hold) is skipped under the reservation lock", async () => {
    const due = await reserved(new Date(Date.now() - HOUR));
    const now = new Date();
    const stale = await repository.listDue(database, now, 10_000, undefined);
    expect(stale.map((row) => row.id)).toContain(due.reservationId);
    await hold([due.reservationId]);
    vi.spyOn(repository, "listDue").mockResolvedValueOnce(stale);

    const result = await service.expireDue(now, { limit: 10_000 });
    expect(result.failures).toEqual([]);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
    expect(await heldRow(due.reservationId)).toEqual({ status: "active", expiry_held: true });
  });

  it("clearing the hold gives the reservation back to its own expiry: the next sweep expires it", async () => {
    const due = await reserved(new Date(Date.now() - HOUR));
    await hold([due.reservationId]);
    expect(await clear([due.reservationId, MISSING_ID])).toEqual([
      { reservationId: due.reservationId, result: { ok: true } },
      { reservationId: MISSING_ID, result: { ok: false, reason: "reservation_not_found" } },
    ]);
    expect(await heldRow(due.reservationId)).toEqual({ status: "active", expiry_held: false });
    await service.expireDue(new Date(), { limit: 10_000 });
    expect((await heldRow(due.reservationId)).status).toBe("expired");
    await expectLevelInvariants(pool, due.variantId, due.locationId);
  });

  it("clearing a reservation that already left active is a no-op success (the flag went with it)", async () => {
    const live = await reserved(new Date(Date.now() + HOUR));
    await service.release(live.reservationId);
    expect(await clear([live.reservationId])).toEqual([
      { reservationId: live.reservationId, result: { ok: true } },
    ]);
  });

  it("commit and release of a held reservation clear the flag in the same write (CHECK expiry_held => active)", async () => {
    const committed = await reserved(new Date(Date.now() + HOUR));
    const released = await reserved(new Date(Date.now() + HOUR));
    await hold([committed.reservationId, released.reservationId]);

    const commit = await inTransaction(database, (tx) =>
      service.commitManyIn(tx, [committed.reservationId], { reference: "ORD-HOLD" }),
    );
    expect(commit[0]?.result.ok).toBe(true);
    expect(await heldRow(committed.reservationId)).toEqual({
      status: "committed",
      expiry_held: false,
    });

    const release = await inTransaction(database, (tx) =>
      service.releaseManyIn(tx, [released.reservationId]),
    );
    expect(release[0]?.result.ok).toBe(true);
    expect(await heldRow(released.reservationId)).toEqual({
      status: "released",
      expiry_held: false,
    });
    await expectLevelInvariants(pool, committed.variantId, committed.locationId);
  });

  it("checkCommitManyIn: a dry run of committing every reservation, which writes nothing", async () => {
    const ready = await reserved(new Date(Date.now() + HOUR));
    const backordered = await world.variant({ onHand: 0, allowBackorder: true });
    const short = await service.reserve({
      variantId: backordered.variantId,
      quantity: 2,
      expiresAt: new Date(Date.now() + HOUR),
      reference: "ORD-HOLD",
    });
    if (!short.ok) throw new Error(short.reason);
    const swept = await reserved(new Date(Date.now() - HOUR));
    await service.expireDue(new Date(), { limit: 10_000 });

    const answers = await inTransaction(database, (tx) =>
      service.checkCommitManyIn(tx, [
        ready.reservationId,
        short.reservation.id,
        swept.reservationId,
      ]),
    );
    const byId = new Map(answers.map((entry) => [entry.reservationId, entry.result]));
    expect(byId.get(ready.reservationId)).toMatchObject({ ok: true });
    expect(byId.get(short.reservation.id)).toEqual({ ok: false, reason: "insufficient_stock" });
    expect(byId.get(swept.reservationId)).toEqual({ ok: false, reason: "not_active" });
    expect((await heldRow(ready.reservationId)).status).toBe("active");
    expect(await levelOf(pool, ready.variantId, ready.locationId)).toEqual({
      on_hand: 3,
      reserved: 1,
    });
  });
});
