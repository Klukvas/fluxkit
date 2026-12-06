import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Logger } from "@nestjs/common";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { keyToRelativePath, type MediaKey } from "@fluxkit/core";
import { createApp } from "../app.factory.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { startApp, type RunningApp } from "../test/app.js";
import { sha256Hex } from "../test/cart-helpers.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { createTestCustomer, type TestCustomer } from "../test/customer-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { startMediaApp } from "../test/media-app.js";
import { ensureMigrated } from "../test/migrate.js";
import { PlacedOrders } from "../test/order-fixtures.js";
import { eventsOf, orderRow } from "../test/order-http.js";
import { OrderMaker } from "../test/order-maker.js";
import { JobsRunner, type JobReport } from "./jobs-runner.js";
import {
  SchedulerLockLostError,
  SCHEDULER_LOCK_APPLICATION_NAME,
  SCHEDULER_LOCK_KEY,
} from "./scheduler-lock.js";
import { SchedulerService } from "./scheduler.service.js";

const START = new Date("2025-10-01T08:00:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A promise a test settles by hand. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the scheduler: advisory lock, ticks, shutdown (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const apps: RunningApp[] = [];
  const catalog = new CartCatalog(pool);
  const placedOrders = new PlacedOrders(pool);
  let first: RunningApp;
  let second: RunningApp;

  const schedulerOf = (running: RunningApp) => running.app.get(SchedulerService);
  const runnerOf = (running: RunningApp) => running.app.get(JobsRunner);

  async function app(options: Parameters<typeof startApp>[0] = {}): Promise<RunningApp> {
    const running = await startApp({
      clock,
      adminAuthenticator: "production-default",
      rateLimits: { checkout: { maxAttempts: 100_000, windowMinutes: 10 } },
      ...options,
    });
    apps.push(running);
    return running;
  }

  /** Whether the advisory lock is free right now, asked from a fresh connection (and given back at once). */
  async function lockIsFree(): Promise<boolean> {
    const client = new pg.Client({ connectionString: requireTestDatabaseUrl() });
    await client.connect();
    try {
      const result = await client.query<{ locked: boolean }>(
        "select pg_try_advisory_lock($1) as locked",
        [SCHEDULER_LOCK_KEY],
      );
      if (result.rows[0]?.locked === true) {
        await client.query("select pg_advisory_unlock($1)", [SCHEDULER_LOCK_KEY]);
        return true;
      }
      return false;
    } finally {
      await client.end();
    }
  }

  beforeAll(async () => {
    await ensureMigrated();
    first = await app();
    second = await app();
    await catalog.init();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await placedOrders.cleanup();
  });

  afterAll(async () => {
    for (const running of apps) {
      await running.app.close();
    }
    await catalog.cleanup();
    await pool.end();
  });

  describe("the advisory lock", () => {
    it("lets one of two instances run a tick at a time; the other skips it, and the lock is free again afterwards", async () => {
      const entered = gate();
      const release = gate();
      const runFirst = vi.spyOn(runnerOf(first), "runAll").mockImplementation(async () => {
        entered.open();
        await release.promise;
        return [];
      });
      const runSecond = vi.spyOn(runnerOf(second), "runAll").mockResolvedValue([]);

      const running = schedulerOf(first).tick();
      await entered.promise;
      expect(await lockIsFree()).toBe(false);
      expect(await schedulerOf(second).tick()).toEqual({ status: "lock_held" });
      expect(runSecond).not.toHaveBeenCalled();

      release.open();
      expect(await running).toEqual({ status: "ran", reports: [] });
      expect(runFirst).toHaveBeenCalledTimes(1);
      expect(await lockIsFree()).toBe(true);
      expect(await schedulerOf(second).tick()).toEqual({ status: "ran", reports: [] });
      expect(runSecond).toHaveBeenCalledTimes(1);
    });

    it("never lets two instances run jobs at the same moment, over many simultaneous ticks", async () => {
      let active = 0;
      let overlapped = false;
      let runs = 0;
      const observe = async (): Promise<JobReport[]> => {
        active += 1;
        runs += 1;
        overlapped ||= active > 1;
        await sleep(15);
        active -= 1;
        return [];
      };
      vi.spyOn(runnerOf(first), "runAll").mockImplementation(observe);
      vi.spyOn(runnerOf(second), "runAll").mockImplementation(observe);
      for (let round = 0; round < 10; round += 1) {
        await Promise.all([schedulerOf(first).tick(), schedulerOf(second).tick()]);
      }
      expect(overlapped).toBe(false);
      expect(runs).toBeGreaterThanOrEqual(10);
    });

    it("leaves no connection behind after a tick, a skipped tick or a failed tick", async () => {
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      vi.spyOn(runnerOf(first), "runAll").mockResolvedValue([]);
      await schedulerOf(first).tick();
      vi.spyOn(runnerOf(second), "runAll").mockRejectedValueOnce(new Error("boom"));
      await schedulerOf(second).tick();
      const entered = gate();
      const release = gate();
      vi.spyOn(runnerOf(first), "runAll").mockImplementationOnce(async () => {
        entered.open();
        await release.promise;
        return [];
      });
      const holding = schedulerOf(first).tick();
      await entered.promise;
      await schedulerOf(second).tick();
      release.open();
      await holding;
      const open = await pool.query(
        `select count(*)::int as count from pg_stat_activity
          where application_name = $1 and datname = current_database()`,
        [SCHEDULER_LOCK_APPLICATION_NAME],
      );
      expect(open.rows[0]).toEqual({ count: 0 });
    });

    it("releases the lock when the jobs throw (the tick reports failed and logs, and the next tick runs)", async () => {
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      vi.spyOn(runnerOf(first), "runAll").mockRejectedValueOnce(
        new TypeError("secret buyer@example.test"),
      );
      expect(await schedulerOf(first).tick()).toEqual({ status: "failed" });
      expect(errors.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
        "Scheduler tick failed: TypeError cause=TypeError",
      );
      expect(errors.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain(
        "buyer@example.test",
      );
      expect(await lockIsFree()).toBe(true);
      expect(await schedulerOf(second).tick()).toMatchObject({ status: "ran" });
    });

    it("is released when the holder's connection dies (a crashed process), so another instance takes over", async () => {
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const entered = gate();
      const release = gate();
      vi.spyOn(runnerOf(first), "runAll").mockImplementation(async () => {
        entered.open();
        await release.promise;
        return [];
      });
      vi.spyOn(runnerOf(second), "runAll").mockResolvedValue([]);
      const running = schedulerOf(first).tick();
      await entered.promise;
      expect(await schedulerOf(second).tick()).toEqual({ status: "lock_held" });

      // The database ends the holder's session, as it does when the process dies.
      const killed = await pool.query<{ terminated: boolean }>(
        `select pg_terminate_backend(l.pid) as terminated from pg_locks l
          where l.locktype = 'advisory' and l.granted
            and l.database = (select oid from pg_database where datname = current_database())
            and l.classid = 0 and l.objid = $1 and l.objsubid = 1`,
        [SCHEDULER_LOCK_KEY],
      );
      expect(killed.rows.map((row) => row.terminated)).toEqual([true]);
      for (let waited = 0; waited < 50 && !(await lockIsFree()); waited += 1) {
        await sleep(20);
      }
      expect(await lockIsFree()).toBe(true);
      expect(await schedulerOf(second).tick()).toMatchObject({ status: "ran" });

      // The first tick fails without taking the process down.
      release.open();
      await expect(running).resolves.toEqual({ status: "failed" });
    });

    it("starts no job when the connection is lost in the same read as the reply that grants the lock", async () => {
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const runner = vi.spyOn(runnerOf(first), "runAll").mockResolvedValue([]);
      const query = pg.Client.prototype.query;
      // The fatal error is emitted after the grant arrives and before the caller resumes, as pg does when both are in one buffer.
      vi.spyOn(pg.Client.prototype, "query").mockImplementation(async function (
        this: pg.Client,
        ...args: Parameters<typeof query>
      ) {
        const result: unknown = await Reflect.apply(query, this, args);
        if (String(args[0]).includes("pg_try_advisory_lock")) {
          this.emit("error", Object.assign(new Error("terminated"), { code: "57P01" }));
        }
        return result;
      } as typeof query);
      expect(await schedulerOf(first).tick()).toEqual({ status: "failed" });
      vi.mocked(pg.Client.prototype.query).mockRestore();
      expect(runner).not.toHaveBeenCalled();
      expect(errors.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
        "Scheduler tick failed: SchedulerLockLostError",
      );
      expect(await lockIsFree()).toBe(true);
    });

    it("keeps the result of a pass whose connection is lost only during the unlock, after every job finished", async () => {
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      vi.spyOn(runnerOf(first), "runAll").mockResolvedValue([]);
      const query = pg.Client.prototype.query;
      vi.spyOn(pg.Client.prototype, "query").mockImplementation(async function (
        this: pg.Client,
        ...args: Parameters<typeof query>
      ) {
        if (String(args[0]).includes("pg_advisory_unlock")) {
          this.emit("error", Object.assign(new Error("terminated"), { code: "57P01" }));
        }
        return (await Reflect.apply(query, this, args)) as unknown;
      } as typeof query);
      expect(await schedulerOf(first).tick()).toEqual({ status: "ran", reports: [] });
      vi.mocked(pg.Client.prototype.query).mockRestore();
      expect(errors.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
        "SchedulerLockLostError: scheduler lock connection lost code=57P01",
      );
      expect(await lockIsFree()).toBe(true);
    });

    it.each([false, true])(
      "aborts a pass when its lock connection is lost (work throws: %s)",
      async (workThrows) => {
        const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const entered = gate();
        const release = gate();
        const workError = new Error("secret connection details");
        let signal: AbortSignal | undefined;
        vi.spyOn(runnerOf(first), "runAll").mockImplementation(async (_now, options) => {
          signal = options?.signal;
          entered.open();
          await release.promise;
          if (workThrows) throw workError;
          return [];
        });
        const running = schedulerOf(first).tick();
        try {
          await entered.promise;
          const killed = await pool.query<{ terminated: boolean }>(
            `select pg_terminate_backend(pid) as terminated from pg_stat_activity
              where application_name = $1 and datname = current_database()`,
            [SCHEDULER_LOCK_APPLICATION_NAME],
          );
          expect(killed.rows.map((row) => row.terminated)).toEqual([true]);
          for (let waited = 0; waited < 100 && !signal?.aborted; waited += 1) {
            await sleep(20);
          }
          expect(signal?.aborted).toBe(true);
          expect(signal?.reason).toBeInstanceOf(SchedulerLockLostError);
          // pg emits error and end for the same loss: one loud lock-loss log before work settles.
          expect(errors.mock.calls).toHaveLength(1);
        } finally {
          release.open();
          await running;
        }
        expect(await running).toEqual({ status: "failed" });
        expect(signal?.reason).toMatchObject(
          workThrows ? { cause: workError } : { name: "SchedulerLockLostError" },
        );
        const logged = errors.mock.calls.map((call) => String(call[0])).join("\n");
        expect(logged).toContain("SchedulerLockLostError: scheduler lock connection lost");
        expect(logged).toContain("Scheduler tick failed: SchedulerLockLostError");
        expect(logged).not.toContain("secret connection details");
        expect(await lockIsFree()).toBe(true);
      },
    );
  });

  describe("ticks", () => {
    it("a tick that starts while this process is still in the previous one does nothing", async () => {
      const entered = gate();
      const release = gate();
      const runner = vi.spyOn(runnerOf(first), "runAll").mockImplementation(async () => {
        entered.open();
        await release.promise;
        return [];
      });
      const running = schedulerOf(first).tick();
      await entered.promise;
      expect(await schedulerOf(first).tick()).toEqual({ status: "overlap" });
      expect(await schedulerOf(first).tick()).toEqual({ status: "overlap" });
      release.open();
      expect(await running).toMatchObject({ status: "ran" });
      expect(runner).toHaveBeenCalledTimes(1);
      expect(await schedulerOf(first).tick()).toMatchObject({ status: "ran" });
    });

    describe("skipped ticks are not silent (review fix Medium 2, ADR 0025)", () => {
      let release = gate();

      /** Holds a tick of `holder` open, runs `skipper.tick()` `times` times, then lets the holder finish. */
      async function skipTicks(holder: RunningApp, skipper: RunningApp, times: number) {
        const reached = gate();
        release = gate();
        vi.spyOn(runnerOf(holder), "runAll").mockImplementationOnce(async () => {
          reached.open();
          await release.promise;
          return [];
        });
        const running = schedulerOf(holder).tick();
        await reached.promise;
        const outcomes: string[] = [];
        for (let index = 0; index < times; index += 1) {
          outcomes.push((await schedulerOf(skipper).tick()).status);
        }
        release.open();
        await running;
        return outcomes;
      }

      it("logs every skipped tick at debug, warns once the same reason repeats 3 times in a row and then every 30th, and counts them", async () => {
        const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const debug = vi.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
        const before = schedulerOf(first).skippedTicks();
        const outcomes = await skipTicks(first, first, 40);
        expect(outcomes.every((status) => status === "overlap")).toBe(true);
        expect(debug.mock.calls.filter((call) => String(call[0]).includes("skipped"))).toHaveLength(
          40,
        );
        const warnings = warn.mock.calls.map((call) => String(call[0]));
        expect(warnings.filter((line) => line.includes("overlap"))).toHaveLength(2);
        expect(warnings[0]).toContain("3 ticks in a row");
        expect(warnings[1]).toContain("33 ticks in a row");
        expect(schedulerOf(first).skippedTicks().overlap - before.overlap).toBe(40);
      });

      it("treats a lock held by another instance the same way", async () => {
        const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        vi.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
        const outcomes = await skipTicks(first, second, 4);
        expect(outcomes.every((status) => status === "lock_held")).toBe(true);
        expect(
          warn.mock.calls.filter((call) => String(call[0]).includes("lock_held")),
        ).toHaveLength(1);
      });

      it("a tick that runs starts the count of skips again (2 skips, a run, 2 skips never reach 3)", async () => {
        const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        vi.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
        await skipTicks(first, second, 2);
        vi.spyOn(runnerOf(second), "runAll").mockResolvedValue([]);
        expect(await schedulerOf(second).tick()).toMatchObject({ status: "ran" });
        await skipTicks(first, second, 2);
        expect(warn.mock.calls.filter((call) => String(call[0]).includes("lock_held"))).toEqual([]);
      });
    });

    it("runs every job with now = the injected clock, never the wall clock", async () => {
      const runner = vi.spyOn(runnerOf(first), "runAll").mockResolvedValue([]);
      clock.set(new Date("2025-10-02T03:04:05.678Z"));
      await schedulerOf(first).tick();
      expect(runner).toHaveBeenCalledWith(new Date("2025-10-02T03:04:05.678Z"), {
        signal: expect.any(AbortSignal),
      });
      clock.set(START);
    });

    it("does real work: a stale order, an expired cart, an expired session and a waiting event are all handled in one tick", async () => {
      const maker = new OrderMaker(catalog, placedOrders, pool, () => first.baseUrl);
      const db = first.app.get<Database>(DRIZZLE);
      const customer: TestCustomer = await createTestCustomer(db);
      try {
        clock.set(START);
        const order = await maker.place([{ quantity: 2 }]);
        const dead = await pool.query<{ id: string }>(
          `insert into cart (token_hash, created_at, updated_at, expires_at)
           values ($1, $2, $2, $3) returning id`,
          [
            sha256Hex(randomUUID()),
            new Date(START.getTime() - 40 * DAY),
            new Date(START.getTime() - DAY),
          ],
        );
        await pool.query(
          `insert into customer_session (customer_id, token_hash, created_at, last_seen_at, expires_at)
           values ($1, $2, $3, $3, $4)`,
          [
            customer.id,
            sha256Hex(randomUUID()),
            new Date(START.getTime() - 90 * DAY),
            new Date(START.getTime() - MINUTE),
          ],
        );
        clock.set(new Date((await orderRow(pool, order.number)).expires_at.getTime() + MINUTE));
        const outcome = await schedulerOf(first).tick();
        expect(outcome.status).toBe("ran");
        expect(outcome.status === "ran" && outcome.reports.every((report) => report.ok)).toBe(true);
        expect((await orderRow(pool, order.number)).status).toBe("expired");
        expect((await eventsOf(pool, order.id)).map((event) => event.type)).toEqual([
          "order.placed",
          "order.expired",
        ]);
        expect(
          (await pool.query("select 1 from cart where id = $1", [dead.rows[0]?.id])).rowCount,
        ).toBe(0);
        expect(
          (await pool.query("select 1 from customer_session where customer_id = $1", [customer.id]))
            .rowCount,
        ).toBe(0);
      } finally {
        clock.set(START);
        await placedOrders.cleanup();
        await pool.query("delete from customer where id = $1", [customer.id]);
      }
    });

    it("a tick deletes an abandoned upload and its file (real MEDIA_DIR, injected clock)", async () => {
      const media = await startMediaApp({ clock });
      const key = `${randomUUID().replaceAll("-", "")}.webp` as MediaKey;
      const path = join(media.mediaDir, keyToRelativePath(key));
      try {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "webp-bytes");
        await pool.query(
          `insert into media_upload (storage_key, content_type, byte_size, width, height, sha256, created_at)
           values ($1, 'image/webp', 10, 1, 1, $2, $3)`,
          [key, "d".repeat(64), new Date(START.getTime() - 25 * 60 * MINUTE)],
        );
        const outcome = await schedulerOf(media).tick();
        expect(outcome.status).toBe("ran");
        const report =
          outcome.status === "ran"
            ? outcome.reports.find((candidate) => candidate.name === "delete-abandoned-uploads")
            : undefined;
        expect(report).toMatchObject({ ok: true, result: { deleted: 1, truncated: false } });
        expect(
          (await pool.query("select 1 from media_upload where storage_key = $1", [key])).rowCount,
        ).toBe(0);
        expect(existsSync(path)).toBe(false);
      } finally {
        await pool.query("delete from media_upload where storage_key = $1", [key]);
        await media.close();
      }
    });

    it("an unreachable database makes the tick report failed instead of throwing", async () => {
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const lost = await createApp(
        {
          databaseUrl: "postgres://fluxkit:wrong@127.0.0.1:1/none",
          enabledFeatures: [],
          featuresDir: undefined,
        },
        { logLevels: [] },
      );
      try {
        await lost.init();
        expect(await lost.get(SchedulerService).tick()).toEqual({ status: "failed" });
      } finally {
        await lost.close();
      }
    });
  });

  describe("the timer", () => {
    it("is not started when the scheduler is disabled (the default of the test app)", async () => {
      const idle = await app({ schedulerEnabled: false, schedulerIntervalSeconds: 0.05 });
      const runner = vi.spyOn(runnerOf(idle), "runAll").mockResolvedValue([]);
      await sleep(300);
      expect(runner).not.toHaveBeenCalled();
    });

    it("ticks on its interval, with the injected clock, and stops for good at shutdown", async () => {
      const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
      const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
      const ticking = await startApp({
        clock,
        adminAuthenticator: "production-default",
        schedulerEnabled: true,
        schedulerIntervalSeconds: 0.1,
      });
      const runner = vi.spyOn(runnerOf(ticking), "runAll").mockResolvedValue([]);
      for (let waited = 0; waited < 100 && runner.mock.calls.length < 3; waited += 1) {
        await sleep(30);
      }
      expect(runner.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(runner.mock.calls.every((call) => call[0].getTime() === START.getTime())).toBe(true);
      const created = setIntervalSpy.mock.calls.findIndex((call) => call[1] === 100);
      expect(created).toBeGreaterThanOrEqual(0);
      const handle = setIntervalSpy.mock.results[created]?.value as NodeJS.Timeout;
      await ticking.app.close();
      expect(clearIntervalSpy).toHaveBeenCalledWith(handle);
      const after = runner.mock.calls.length;
      await sleep(400);
      expect(runner.mock.calls.length).toBe(after);
      expect(await schedulerOf(ticking).tick()).toEqual({ status: "stopped" });
    });

    it("shutdown waits for a tick that is running before the database is closed", async () => {
      const ticking = await startApp({
        clock,
        adminAuthenticator: "production-default",
        schedulerEnabled: true,
        schedulerIntervalSeconds: 0.1,
      });
      const entered = gate();
      const release = gate();
      vi.spyOn(runnerOf(ticking), "runAll").mockImplementation(async () => {
        entered.open();
        await release.promise;
        return [];
      });
      await entered.promise;
      let closed = false;
      const closing = ticking.app.close().then(() => {
        closed = true;
      });
      await sleep(200);
      expect(closed).toBe(false);
      release.open();
      await closing;
      expect(closed).toBe(true);
    });

    it("keeps GET /health independent of the scheduler", async () => {
      const ticking = await startApp({ schedulerEnabled: true, schedulerIntervalSeconds: 60 });
      try {
        const response = await fetch(`${ticking.baseUrl}/health`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: "ok", rateLimitStore: "memory" });
      } finally {
        await ticking.app.close();
      }
    });
  });
});
