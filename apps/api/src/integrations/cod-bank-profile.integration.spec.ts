import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";
import type { AdminRole } from "@fluxkit/core";
import { Logger } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PasswordHasher } from "../auth/password-hasher.js";
import { AdminStepUpService } from "../auth/step-up/admin-step-up.service.js";
import type { ProblemBody } from "../common/problem.filter.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { codBankProfileVersion } from "../database/schema/cod-bank-profile.js";
import { adminAuditEvent, adminSession, adminUser, integration } from "../database/schema/index.js";
import { createTestAdminUser, deleteTestAdminUsers } from "../test/admin-user-fixtures.js";
import { startApp, type RunningApp, type StartAppOptions } from "../test/app.js";
import { sessionCookieOf } from "../test/auth-http.js";
import { requireEnv } from "../test/env.js";
import { http, type HttpOptions, type HttpResult } from "../test/http.js";
import {
  createManagedShippingFixture,
  testSecretsKeyRing,
  type ManagedShippingFixture,
} from "../test/integration-provider-fixture.js";
import { ensureMigrated } from "../test/migrate.js";
import { captureLogs } from "../test/shipping-fixtures.js";
import { Shopper } from "../test/shopper.js";
import type {
  GetCodBankProfileResponse,
  PutCodBankProfileBody,
  PutCodBankProfileResponse,
} from "./cod-bank-profile.schemas.js";
import type { IntegrationListResponse, IntegrationResponse } from "./integrations.schemas.js";

const PASSWORD = "invented-bank-profile-test-password";
const ACTION = "integration.cod_bank_profile_saved";
const FIRST = {
  contractNumber: "Synthetic COD agreement",
  merchantTaxId: "0000000137",
  iban: "UA890000000000000000000000000",
  currency: "UAH",
} as const;
const SECOND = {
  contractNumber: "Synthetic replacement agreement",
  merchantTaxId: "00000138",
  iban: "UA13000000000000000000000000A",
  currency: "UAH",
} as const;

const profilePath = (id: string) => `/admin/integrations/${id}/cod-bank-profile`;
const bodyFor = (expectedVersion: number): PutCodBankProfileBody => ({
  ...FIRST,
  expectedVersion,
  currentPassword: PASSWORD,
});

const INSPECT_ALL = { depth: null, maxArrayLength: null, maxStringLength: null } as const;

/**
 * Renders a logger argument every way it could reach a log: a lazy message (a function Nest calls first) by its result,
 * a class by its name, and an object both through its own `inspect.custom` and without it, so neither can hide a value.
 */
function formatLogArgument(arg: unknown): string {
  if (typeof arg === "function") {
    return /^class[\s{]/.test(Function.prototype.toString.call(arg))
      ? arg.name
      : formatLogArgument((arg as () => unknown)());
  }
  if (typeof arg === "string") return arg;
  return `${inspect(arg, { ...INSPECT_ALL, customInspect: false })} ${inspect(arg, { ...INSPECT_ALL, customInspect: true })}`;
}

function captureProfileLogs() {
  return captureLogs(formatLogArgument);
}

it("captures nested values from static, instance and lazy logger calls", () => {
  const logs = captureProfileLogs();
  try {
    Logger.warn({ context: { profile: { value: "synthetic-static-log-marker" } } });
    new Logger("CodBankProfileFixture").error("Fixture error", {
      context: { profile: { value: "synthetic-instance-log-marker" } },
    });
    Logger.log(() => ({ profile: { value: "synthetic-lazy-log-marker" } }));
    Logger.log(() => ({ [inspect.custom]: () => "synthetic-custom-inspect-marker" }));
    Logger.log(
      class SyntheticLogClass {
        readonly kind = "fixture";
      },
    );
    expect(logs.text()).toContain("synthetic-static-log-marker");
    expect(logs.text()).toContain("synthetic-instance-log-marker");
    new Logger("synthetic-context-marker").warn("Fixture warning");
    expect(logs.text()).toContain("synthetic-lazy-log-marker");
    expect(logs.text()).toContain("synthetic-context-marker");
    expect(logs.text()).toContain("synthetic-custom-inspect-marker");
    expect(logs.text()).toContain("SyntheticLogClass");
  } finally {
    logs.stop();
  }
});

function expectProblem(
  result: HttpResult<ProblemBody>,
  status: number,
  code: string,
  rule?: string,
) {
  expect(result.status).toBe(status);
  expect(result.headers.get("content-type")).toContain("application/problem+json");
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(result.body).toMatchObject({ status, code, ...(rule === undefined ? {} : { rule }) });
}

function expectPrivateSuccess(result: HttpResult, status = 200) {
  expect(result.status).toBe(status);
  expect(result.headers.get("cache-control")).toBe("no-store");
}

function requireItem(items: IntegrationResponse[], code: string): IntegrationResponse {
  const item = items.find((entry) => entry.providerCode === code);
  if (item === undefined) throw new Error(`Missing fixture integration ${code}`);
  return item;
}

async function addManifest(dir: string, code: string, kind: "shipping" | "email"): Promise<void> {
  const folder = join(dir, code);
  await mkdir(folder);
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({
      name: `fixture-${code}`,
      type: "module",
      main: "./index.js",
      fluxkit: {
        provider: code,
        kind,
        secrets: [{ field: "api_key", purpose: "outbound", env: `${code.toUpperCase()}_API_KEY` }],
      },
    }),
  );
  // Payout saves and reads must not load this entry, even without an enabled shipping client.
  await writeFile(join(folder, "index.js"), 'throw new Error("Unexpected provider load.");');
}

describe("owner-only COD bank profiles (real API, Postgres and Redis)", () => {
  const users: string[] = [];
  const apps: RunningApp[] = [];
  const suffix = randomUUID().replaceAll("-", "");
  const otherCarrier = `bank_other_${suffix}`;
  const raceCarrier = `bank_race_${suffix}`;
  const limitCarrier = `bank_limit_${suffix}`;
  const wrongKind = `bank_mail_${suffix}`;
  let fixture: ManagedShippingFixture;
  let running: RunningApp;
  let db: Database;
  let address = 0;

  async function launch(options: StartAppOptions = {}): Promise<RunningApp> {
    const app = await startApp({
      adminAuthenticator: "production-default",
      integrationProvidersDir: fixture.dir,
      redisUrl: requireEnv("REDIS_URL"),
      rateLimitKeyPrefix: `cod-bank-${randomUUID()}`,
      trustProxy: 1,
      shippingDelegated: true,
      secretsKeyRing: testSecretsKeyRing(),
      ...options,
    });
    apps.push(app);
    return app;
  }

  beforeAll(async () => {
    await ensureMigrated();
    fixture = await createManagedShippingFixture();
    await Promise.all([
      addManifest(fixture.dir, otherCarrier, "shipping"),
      addManifest(fixture.dir, raceCarrier, "shipping"),
      addManifest(fixture.dir, limitCarrier, "shipping"),
      addManifest(fixture.dir, wrongKind, "email"),
    ]);
    running = await launch();
    db = running.app.get<Database>(DRIZZLE);
  });

  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    try {
      if (db !== undefined) await deleteTestAdminUsers(db, users);
    } finally {
      for (const app of apps) await app.app.close();
      await fixture?.remove();
    }
  });

  async function signIn(role: AdminRole = "owner", app = running, clientAddress?: string) {
    const user = await createTestAdminUser(db, { role, password: PASSWORD });
    users.push(user.id);
    const ip = clientAddress ?? `192.0.2.${String(++address)}`;
    const signed = await http(app.baseUrl, "POST", "/admin/auth/login", {
      headers: { "x-forwarded-for": ip },
      body: { email: user.email, password: PASSWORD },
    });
    const cookie = sessionCookieOf(signed);
    if (signed.status !== 200 || cookie === undefined)
      throw new Error(`Bank profile fixture login returned ${signed.status}`);
    const call = <T>(method: "GET" | "PUT" | "POST", path: string, opts: HttpOptions = {}) =>
      http<T>(app.baseUrl, method, path, {
        ...opts,
        headers: { cookie, "x-forwarded-for": ip, ...opts.headers },
      });
    return { user, call };
  }

  type Actor = Awaited<ReturnType<typeof signIn>>;

  async function installed(owner: Actor, code = "testship") {
    const list = await owner.call<IntegrationListResponse>("GET", "/admin/integrations");
    expectPrivateSuccess(list);
    return { item: requireItem(list.body.items, code), list: list.body };
  }

  async function read(owner: Actor, id: string) {
    const result = await owner.call<GetCodBankProfileResponse>("GET", profilePath(id));
    expectPrivateSuccess(result);
    return result.body.profile;
  }

  const write = <T = PutCodBankProfileResponse>(
    owner: Actor,
    id: string,
    expectedVersion: number,
    overrides: Record<string, unknown> = {},
  ) =>
    owner.call<T>("PUT", profilePath(id), { body: { ...bodyFor(expectedVersion), ...overrides } });

  function rows(code: string) {
    return db
      .select()
      .from(codBankProfileVersion)
      .where(eq(codBankProfileVersion.providerCode, code))
      .orderBy(asc(codBankProfileVersion.version));
  }

  function audit(id: string) {
    return db
      .select({
        actor: adminAuditEvent.adminUserId,
        action: adminAuditEvent.action,
        targetKind: adminAuditEvent.targetKind,
        target: adminAuditEvent.targetId,
        detail: adminAuditEvent.detail,
      })
      .from(adminAuditEvent)
      .where(eq(adminAuditEvent.targetId, id))
      .orderBy(asc(adminAuditEvent.id));
  }

  it("uses independent versions, preserves old values and works in both credential modes", async () => {
    const owner = await signIn();
    const { item, list } = await installed(owner);
    expect(item.enabled).toBe(false);
    expect(list.storage).toBe("ready");
    const initial = (await read(owner, item.id))?.version ?? 0;
    const first = await write(owner, item.id, initial);
    expectPrivateSuccess(first);

    const other = (await installed(owner, otherCarrier)).item;
    expect(await read(owner, other.id)).toBeNull();
    const independent = await write(owner, other.id, 0);
    expectPrivateSuccess(independent);
    expect(independent.body.profile.version).toBe(1);

    const envApp = await launch({
      secretsKeyRing: undefined,
      shippingDelegated: false,
      integrationEnvironment: { TESTSHIP_API_KEY: "synthetic-env-key" },
      extraShippingProviders: fixture.shipping.envProviders(),
    });
    const envOwner = await signIn("owner", envApp);
    const env = await installed(envOwner);
    expect(env.list.storage).toBe("disabled");
    expect(env.item.secrets[0]?.state).toBe("env");
    expect(await read(envOwner, item.id)).toEqual(first.body.profile);
    const saved = await write(envOwner, item.id, initial + 1, SECOND);
    expectPrivateSuccess(saved);
    const { profile } = saved.body;
    expect(profile).toEqual({
      ...SECOND,
      id: expect.any(String),
      createdAt: expect.any(String),
      version: initial + 2,
    });
    expect(profile.id).not.toBe(first.body.profile.id);
    expect(new Date(profile.createdAt).toISOString()).toBe(profile.createdAt);
    expect(await read(owner, item.id)).toEqual(profile);
    expect((await rows(item.providerCode)).slice(-2)).toEqual([
      {
        ...FIRST,
        id: first.body.profile.id,
        version: initial + 1,
        providerCode: item.providerCode,
        createdAt: new Date(first.body.profile.createdAt),
        createdBy: owner.user.id,
      },
      {
        ...SECOND,
        id: profile.id,
        version: initial + 2,
        providerCode: item.providerCode,
        createdAt: new Date(profile.createdAt),
        createdBy: envOwner.user.id,
      },
    ]);
    expect(await audit(item.id)).toContainEqual({
      actor: envOwner.user.id,
      action: ACTION,
      targetKind: "integration",
      target: item.id,
      detail: { versionId: profile.id },
    });

    const credentials = await owner.call("PUT", `/admin/integrations/${item.id}/secrets/api_key`, {
      body: {
        value: "invented-stored-key",
        currentPassword: PASSWORD,
        expectedRevision: list.revision,
      },
    });
    expectPrivateSuccess(credentials);
    expect(await read(owner, item.id)).toEqual(profile);
  });

  it("protects the owner boundary, rejects unknown and wrong-kind IDs and keeps all answers no-store", async () => {
    const owner = await signIn();
    const { item } = await installed(owner);
    const expected = (await read(owner, item.id))?.version ?? 0;
    const mail = (await installed(owner, wrongKind)).item;
    const [absent] = await db
      .insert(integration)
      .values({
        kind: "shipping",
        providerCode: `bank_absent_${suffix}`,
      })
      .returning();
    if (absent === undefined) throw new Error("Missing uninstalled integration fixture.");
    for (const id of [randomUUID(), mail.id, absent.id]) {
      expectProblem(await owner.call("GET", profilePath(id)), 404, "not_found");
      expectProblem(await write(owner, id, expected), 404, "not_found");
    }
    expectProblem(await owner.call("GET", profilePath("malformed-id")), 400, "validation_failed");
    expectProblem(await write(owner, "malformed-id", expected), 400, "validation_failed");
    for (const role of ["manager", "viewer"] as const) {
      const other = await signIn(role);
      expectProblem(await other.call("GET", profilePath(item.id)), 403, "forbidden");
      expectProblem(await write(other, item.id, expected), 403, "forbidden");
    }
    for (const method of ["GET", "PUT"] as const) {
      const options = method === "GET" ? {} : { body: bodyFor(expected) };
      expectProblem(
        await http(running.baseUrl, method, profilePath(item.id), options),
        401,
        "unauthorized",
      );
    }
    expectProblem(
      await owner.call("PUT", profilePath(item.id), { body: bodyFor(expected), csrf: false }),
      403,
      "forbidden",
    );
    await db.delete(adminSession).where(eq(adminSession.userId, owner.user.id));
    expectProblem(await owner.call("GET", profilePath(item.id)), 401, "unauthorized");
    expectProblem(await write(owner, item.id, expected), 401, "unauthorized");
    expect((await rows(item.providerCode)).at(-1)?.version ?? 0).toBe(expected);
  });

  it.each(["deactivate", "demote", "sign out"] as const)(
    "rechecks the actor and session after password verification when the owner is subject to %s",
    async (change) => {
      const owner = await signIn();
      const { item } = await installed(owner);
      const expected = (await read(owner, item.id))?.version ?? 0;
      const stepUp = running.app.get(AdminStepUpService);
      const verify = stepUp.verify.bind(stepUp);
      vi.spyOn(stepUp, "verify").mockImplementationOnce(async (input) => {
        const proof = await verify(input);
        if (change === "sign out") {
          await db.delete(adminSession).where(eq(adminSession.id, proof.sessionId));
        } else {
          await db
            .update(adminUser)
            .set(change === "demote" ? { role: "manager" } : { isActive: false })
            .where(eq(adminUser.id, proof.userId));
        }
        return proof;
      });
      const refused = await write<ProblemBody>(owner, item.id, expected);
      if (change === "sign out") expectProblem(refused, 401, "unauthorized");
      else expectProblem(refused, 403, "forbidden", "current_password_incorrect");
      expect((await rows(item.providerCode)).at(-1)?.version ?? 0).toBe(expected);
      expect((await audit(item.id)).filter((row) => row.actor === owner.user.id)).toEqual([]);
    },
  );

  it("counts failed passwords, persists code-only audits and refuses attempt six before hashing", async () => {
    const owner = await signIn();
    const { item } = await installed(owner);
    const expected = (await read(owner, item.id))?.version ?? 0;
    const check = () =>
      write<ProblemBody>(owner, item.id, expected, { currentPassword: "wrong-fixture-password" });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const refusal = await check();
      expectProblem(refusal, 403, "forbidden", "current_password_incorrect");
      expect(JSON.stringify(refusal.body)).not.toContain("wrong-fixture-password");
    }
    expect(await audit(owner.user.id)).toEqual(
      Array.from({ length: 5 }, () => ({
        actor: owner.user.id,
        target: owner.user.id,
        targetKind: "admin_user",
        action: "admin_user.step_up_failed",
        detail: { operation: ACTION },
      })),
    );
    const [user] = await db.select().from(adminUser).where(eq(adminUser.id, owner.user.id));
    expect(user?.failedLoginCount).toBe(5);
    expect(user?.lockedUntil).toBeInstanceOf(Date);
    const hasher = running.app.get(PasswordHasher);
    const verify = vi.spyOn(hasher, "verify");
    const dummy = vi.spyOn(hasher, "verifyDummy");
    const refused = await write<ProblemBody>(owner, item.id, expected);
    expectProblem(refused, 429, "too_many_requests");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(verify).not.toHaveBeenCalled();
    expect(dummy).not.toHaveBeenCalled();
    expect((await rows(item.providerCode)).at(-1)?.version ?? 0).toBe(expected);
  });

  it("shares the address window across owners and credential actions", async () => {
    const ip = "192.0.2.200";
    const owners = await Promise.all(Array.from({ length: 5 }, () => signIn("owner", running, ip)));
    const [credentialOwner] = owners;
    const owner = owners[4];
    if (owner === undefined || credentialOwner === undefined)
      throw new Error("Missing fixture owners.");
    const { item, list } = await installed(owner);
    const expected = (await read(owner, item.id))?.version ?? 0;
    const credential = await credentialOwner.call<ProblemBody>(
      "PUT",
      `/admin/integrations/${item.id}/secrets/api_key`,
      {
        body: {
          expectedRevision: list.revision,
          currentPassword: "wrong-fixture-password",
          value: "invented-stored-key",
        },
      },
    );
    expectProblem(credential, 403, "forbidden", "current_password_incorrect");
    for (const actor of owners.slice(0, 4)) {
      const remaining = actor === credentialOwner ? 4 : 5;
      for (let attempt = 0; attempt < remaining; attempt += 1) {
        expectProblem(
          await write(actor, item.id, expected, { currentPassword: "wrong-fixture-password" }),
          403,
          "forbidden",
          "current_password_incorrect",
        );
      }
    }
    const limited = await write<ProblemBody>(owner, item.id, expected);
    expectProblem(limited, 429, "too_many_requests");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await rows(item.providerCode)).at(-1)?.version ?? 0).toBe(expected);
  });

  it("fails closed when the strict Redis windows are unavailable", async () => {
    const app = await launch({ redisUrl: "redis://127.0.0.1:1" });
    const owner = await signIn("owner", app);
    const { item } = await installed(owner);
    const expected = (await read(owner, item.id))?.version ?? 0;
    const hasher = app.app.get(PasswordHasher);
    const verify = vi.spyOn(hasher, "verify");
    const dummy = vi.spyOn(hasher, "verifyDummy");
    const result = await write<ProblemBody>(owner, item.id, expected);
    expectProblem(result, 503, "service_unavailable", "step_up_unavailable");
    expect(Number(result.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(verify).not.toHaveBeenCalled();
    expect(dummy).not.toHaveBeenCalled();
    expect((await rows(item.providerCode)).at(-1)?.version ?? 0).toBe(expected);
  });

  it("serializes first and later saves after both owners have passed verification", async () => {
    const owners = await Promise.all([signIn(), signIn()]);
    const [first, second] = owners;
    if (first === undefined || second === undefined)
      throw new Error("Expected two fixture owners.");
    const { item } = await installed(first, raceCarrier);
    expect(await read(first, item.id)).toBeNull();
    const stepUp = running.app.get(AdminStepUpService);
    const realVerify = stepUp.verify.bind(stepUp);

    for (const version of [0, 1]) {
      let release: () => void = () => {
        throw new Error("The verification barrier was not initialized.");
      };
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      let ready = 0;
      const spy = vi.spyOn(stepUp, "verify").mockImplementation(async (input) => {
        try {
          const proof = await realVerify(input);
          if (++ready === 2) release();
          await barrier;
          return proof;
        } catch (error) {
          release();
          throw error;
        }
      });
      const [a, b] = await Promise.all([
        write<PutCodBankProfileResponse & ProblemBody>(first, item.id, version),
        write<PutCodBankProfileResponse & ProblemBody>(second, item.id, version, SECOND),
      ]);
      spy.mockRestore();
      expect(ready).toBe(2);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const [winner, loser, actor] = a.status === 200 ? [a, b, first] : [b, a, second];
      expectPrivateSuccess(winner);
      expectProblem(loser, 409, "rule_violation", "cod_bank_profile_version_stale");
      expect(winner.body.profile).toEqual({
        ...(actor === first ? FIRST : SECOND),
        id: expect.any(String),
        createdAt: expect.any(String),
        version: version + 1,
      });
      expect(await read(first, item.id)).toEqual(winner.body.profile);
      const saved = await rows(item.providerCode);
      expect(saved).toHaveLength(version + 1);
      expect(saved.at(-1)).toMatchObject({ id: winner.body.profile.id, createdBy: actor.user.id });
      expect(await audit(item.id)).toHaveLength(version + 1);
      expect(await audit(item.id)).toContainEqual({
        actor: actor.user.id,
        target: item.id,
        targetKind: "integration",
        action: ACTION,
        detail: { versionId: winner.body.profile.id },
      });
      expectProblem(
        await write<ProblemBody>(actor, item.id, version),
        409,
        "rule_violation",
        "cod_bank_profile_version_stale",
      );
      expect(await rows(item.providerCode)).toEqual(saved);
      expect(await audit(item.id)).toHaveLength(version + 1);
    }
  });

  it("distinguishes a stale revision from exhaustion at the signed int32 ceiling", async () => {
    const owner = await signIn();
    const { item } = await installed(owner, limitCarrier);
    const ceiling = 2_147_483_647;
    await db
      .insert(codBankProfileVersion)
      .values({ ...FIRST, providerCode: limitCarrier, version: ceiling });
    expectProblem(
      await write<ProblemBody>(owner, item.id, ceiling - 1),
      409,
      "rule_violation",
      "cod_bank_profile_version_stale",
    );
    expectProblem(
      await write<ProblemBody>(owner, item.id, ceiling),
      409,
      "rule_violation",
      "cod_bank_profile_version_exhausted",
    );
    expect(await rows(limitCarrier)).toHaveLength(1);
    expect(await audit(item.id)).toEqual([]);
  });

  it("sanitizes validation and storage failures and rolls back an audit failure", async () => {
    const owner = await signIn();
    const { item } = await installed(owner);
    const before = await rows(item.providerCode);
    const expected = before.at(-1)?.version ?? 0;
    const beforeAudit = await audit(item.id);
    const sentinel = "COD-UNEXPECTED-KEY-SENTINEL";
    const badIban = "UA880000000000000000000000000";
    const logs = captureProfileLogs();
    try {
      const unknown = await write<ProblemBody>(owner, item.id, expected, {
        [sentinel]: FIRST.iban,
      });
      expectProblem(unknown, 400, "validation_failed");
      expect(unknown.body.errors).toEqual([{ path: "", code: "unknown_field" }]);
      const checksum = await write<ProblemBody>(owner, item.id, expected, { iban: badIban });
      expectProblem(checksum, 400, "validation_failed");
      expect(checksum.body.errors).toEqual([{ path: "iban", code: "invalid" }]);
      for (const overrides of [
        { currency: "USD" },
        { merchantTaxId: "123" },
        { contractNumber: " trailing " },
        { expectedVersion: -1 },
        { expectedVersion: 2_147_483_648 },
        { currentPassword: undefined },
      ]) {
        expectProblem(await write(owner, item.id, expected, overrides), 400, "validation_failed");
      }
      const malformed = await owner.call<ProblemBody>("PUT", profilePath(item.id), {
        rawBody: `{"contractNumber":"${sentinel}"`,
      });
      expectProblem(malformed, 400, "validation_failed");

      const insertFailed = await failedInsert(owner, item.id, expected);
      expectProblem(insertFailed, 500, "internal_error");
      expect(await rows(item.providerCode)).toEqual(before);
      const auditFailed = await failedAudit(owner, item.id, expected);
      expectProblem(auditFailed, 500, "internal_error");
      expect(await rows(item.providerCode)).toEqual(before);
      expect(await audit(item.id)).toEqual(beforeAudit);
      for (const [result, diagnostic] of [
        [insertFailed, "stage=insert sqlstate=P0001"],
        [auditFailed, "stage=audit sqlstate=23514"],
      ] as const) {
        expect(logs.text()).toContain(diagnostic);
        expect(JSON.stringify(result.body)).not.toContain(diagnostic);
      }
      expect(logs.text()).not.toContain("test failure");
      expect(logs.text()).not.toContain("test audit constraint failure");
      expect(logs.text()).not.toContain("Failed query:");
      for (const value of [
        FIRST.contractNumber,
        FIRST.iban,
        FIRST.merchantTaxId,
        PASSWORD,
        sentinel,
        badIban,
      ]) {
        expect(logs.text()).not.toContain(value);
        for (const response of [unknown, checksum, malformed, insertFailed, auditFailed]) {
          expect(JSON.stringify(response.body)).not.toContain(value);
        }
      }
    } finally {
      logs.stop();
    }
  });

  async function failedInsert(owner: Actor, id: string, version: number) {
    await db.execute(
      sql.raw(`
      create function bank_profile_test_fail_insert() returns trigger language plpgsql as $$
      begin raise exception 'test failure % % %', new.contract_number, new.merchant_tax_id, new.iban; end; $$;
      create trigger bank_profile_test_fail_insert before insert on cod_bank_profile_version
        for each row execute function bank_profile_test_fail_insert();
    `),
    );
    try {
      return await write<ProblemBody>(owner, id, version);
    } finally {
      await db.execute(
        sql.raw(`
        drop trigger bank_profile_test_fail_insert on cod_bank_profile_version;
        drop function bank_profile_test_fail_insert();
      `),
      );
    }
  }

  async function failedAudit(owner: Actor, id: string, version: number) {
    await db.execute(
      sql.raw(`
      create function bank_profile_test_fail_audit() returns trigger language plpgsql as $$
      begin
        if new.action = 'integration.cod_bank_profile_saved' then
          raise exception 'test audit constraint failure' using errcode = 'check_violation';
        end if;
        return new;
      end; $$;
      create trigger bank_profile_test_fail_audit before insert on admin_audit_event
        for each row execute function bank_profile_test_fail_audit();
    `),
    );
    try {
      return await write<ProblemBody>(owner, id, version);
    } finally {
      await db.execute(
        sql.raw(`
        drop trigger bank_profile_test_fail_audit on admin_audit_event;
        drop function bank_profile_test_fail_audit();
      `),
      );
    }
  }

  it("keeps a saved profile out of credentials, shipping settings, customer rights, outbox and logs", async () => {
    const app = await launch({
      shippingDelegated: false,
      integrationEnvironment: { TESTSHIP_API_KEY: "synthetic-env-key" },
      extraShippingProviders: fixture.shipping.envProviders(),
    });
    const owner = await signIn("owner", app);
    const manager = await signIn("manager", app);
    const { item } = await installed(owner);
    const current = (await read(owner, item.id))?.version ?? 0;
    const logs = captureProfileLogs();
    try {
      const effects = () =>
        db.execute(sql`
        select (select count(*) from domain_event) as events,
               (select count(*) from email_message) as mails
      `);
      const before = await effects();
      const carrierCalls = fixture.shipping.calls.length;
      const saved = await write(owner, item.id, current);
      expectPrivateSuccess(saved);
      expect((await effects()).rows).toEqual(before.rows);
      expect(fixture.shipping.calls).toHaveLength(carrierCalls);

      const settings = await manager.call("GET", "/admin/shipping/providers/testship/settings");
      expectPrivateSuccess(settings);
      const list = await owner.call("GET", "/admin/integrations");
      const detail = await owner.call("GET", `/admin/integrations/${item.id}`);
      expectPrivateSuccess(list);
      expectPrivateSuccess(detail);

      const shopper = new Shopper(app.baseUrl);
      expect(
        (
          await shopper.post("/store/account/register", {
            email: `bank-shopper-${randomUUID()}@example.test`,
            password: PASSWORD,
            firstName: "Example",
            lastName: "Shopper",
          })
        ).status,
      ).toBe(201);
      const exported = await shopper.get("/store/account/data-export");
      expect(exported.status).toBe(200);
      const erased = await shopper.post("/store/account/delete", {
        password: PASSWORD,
        confirm: true,
      });
      expect(erased.status).toBe(204);
      expect(await read(owner, item.id)).toEqual(saved.body.profile);
      const events = await db.execute(sql`
        select id from domain_event where payload::text like ${`%${FIRST.iban}%`}
          or payload::text like ${`%${FIRST.contractNumber}%`}
          or payload::text like ${`%${FIRST.merchantTaxId}%`}
      `);
      expect(events.rows).toEqual([]);
      for (const value of Object.values(FIRST).filter((value) => value !== "UAH")) {
        expect(logs.text()).not.toContain(value);
        for (const result of [settings, list, detail, exported, erased]) {
          expect(JSON.stringify(result.body ?? null)).not.toContain(value);
        }
      }
    } finally {
      logs.stop();
    }
  });
});
