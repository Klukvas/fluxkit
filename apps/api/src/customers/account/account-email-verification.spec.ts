import { AUTH_TOKEN_LIFETIME_MINUTES } from "@fluxkit/core";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ProblemBody } from "../../common/problem.filter.js";
import { hashAuthToken } from "../../email/auth/auth-token-crypto.js";
import {
  ACCOUNT_PASSWORD,
  AccountEmailWorld,
  LINK_ORIGIN,
  NEW_PASSWORD,
} from "../../test/account-email-world.js";
import { customerCookieOf, customerLoginCookie } from "../../test/customer-http.js";
import { http } from "../../test/http.js";

const RESEND = "/store/account/verify-email/resend";
const MINUTE = 60_000;

describe("customer email verification (ADR 0031 decision 10, optional)", () => {
  let world: AccountEmailWorld;

  beforeAll(async () => {
    world = await AccountEmailWorld.start({
      rateLimits: {
        registration: { maxAttempts: 1_000, windowMinutes: 60 },
        passwordResetConfirm: { maxAttempts: 1_000, windowMinutes: 10 },
        login: { maxAttempts: 1_000, windowMinutes: 10 },
      },
    });
  });

  afterEach(async () => {
    await world.between();
  });

  afterAll(async () => {
    await world.stop();
  });

  async function register(email: string): Promise<{ id: string; cookie: string; body: unknown }> {
    const answer = await world.post<{ customer: { id: string } }>("/store/account/register", {
      email,
      password: ACCOUNT_PASSWORD,
      firstName: "Vera",
      lastName: "Fication",
    });
    expect(answer.status).toBe(201);
    world.customers.push(answer.body.customer.id);
    const cookie = customerCookieOf(answer);
    if (cookie === undefined) {
      throw new Error("no cookie");
    }
    return { id: answer.body.customer.id, cookie, body: answer.body };
  }

  const me = (cookie: string) =>
    http<{ customer: { emailVerified: boolean } }>(world.baseUrl, "GET", "/store/account/me", {
      headers: { cookie },
    });

  async function whileVerificationWaits<T>(
    account: { id: string; cookie: string },
    token: string,
    change: (holder: pg.PoolClient) => Promise<T>,
    beforeVerify?: () => ReturnType<AccountEmailWorld["confirmReset"]>,
  ) {
    const holder = await world.pool.connect();
    let pending: ReturnType<AccountEmailWorld["verify"]> | undefined;
    let reset: ReturnType<AccountEmailWorld["confirmReset"]> | undefined;
    try {
      await holder.query("begin");
      await holder.query("select id from customer where id = $1 for update", [account.id]);
      const waitForCustomerLocks = (count: number) =>
        expect
          .poll(
            async () => {
              const blocked = await world.pool.query<{ waiting: number }>(
                `select count(*)::int as waiting from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
             and query like '%from "customer"%for update%'`,
              );
              return blocked.rows[0]?.waiting;
            },
            { timeout: 3_000 },
          )
          .toBe(count);
      if (beforeVerify !== undefined) {
        reset = beforeVerify();
        void reset.catch(() => undefined);
        await waitForCustomerLocks(1);
      }
      pending = world.verify(token, account.cookie);
      void pending.catch(() => undefined);
      await waitForCustomerLocks(reset === undefined ? 1 : 2);
      await change(holder);
      await holder.query("commit");
      if (reset !== undefined) expect((await reset).status).toBe(204);
      return await pending;
    } finally {
      await holder.query("rollback");
      holder.release();
      if (pending !== undefined) await Promise.allSettled([pending]);
      if (reset !== undefined) await Promise.allSettled([reset]);
    }
  }

  it("registration keeps its answer (plus emailVerified: false) and mails a verification link in DEFAULT_LOCALE", async () => {
    const email = "new-shopper@example.test";
    const created = await register(email);
    expect(created.body).toMatchObject({
      customer: { email, emailVerified: false },
      cartNotices: [],
    });
    const captured = await world.tokenMailTo(email);
    expect(captured.link).toBe(`${LINK_ORIGIN}/uk/account/verify-email#t=${captured.token}`);
    const [token] = await world.tokenRows(created.id);
    expect(token).toMatchObject({ purpose: "email_verification", used_at: null, email });
    expect(token?.expires_at.getTime()).toBe(
      world.clock.now().getTime() + AUTH_TOKEN_LIFETIME_MINUTES.email_verification * MINUTE,
    );
    const [outbox] = await world.outboxRows(created.id);
    expect(outbox).toMatchObject({
      template_key: "customer.verify_email",
      locale: "uk",
      variables: { tokenId: token?.id },
    });
    // The outbox deadline of a 48 h token is min(expiry, created + 1 h).
    expect((outbox?.deadline_at as Date).getTime()).toBe(world.clock.now().getTime() + 60 * MINUTE);
    // A taken email still answers 409 (owner answer 2).
    const taken = await world.post<ProblemBody>("/store/account/register", {
      email,
      password: ACCOUNT_PASSWORD,
      firstName: "Vera",
      lastName: "Again",
    });
    expect(taken.status).toBe(409);
  });

  it("verifies with the link (emailVerified becomes true) and answers 204 again for the used link of a verified customer", async () => {
    const email = "verify-me@example.test";
    const created = await register(email);
    const { token } = await world.tokenMailTo(email);
    expect((await me(created.cookie)).body.customer.emailVerified).toBe(false);
    const verified = await world.verify(token, created.cookie);
    expect(verified.status).toBe(204);
    expect(verified.headers.get("cache-control")).toBe("no-store");
    expect((await me(created.cookie)).body.customer.emailVerified).toBe(true);
    expect((await world.customerRow(created.id))["email_verified_at"]).toEqual(world.clock.now());
    expect((await world.customerRow(created.id))["email_confirmed_in_session_at"]).toEqual(
      world.clock.now(),
    );
    world.clock.advanceMinutes(5);
    expect((await world.verify(token, created.cookie)).status).toBe(204);
    // The second use did not move the verification time.
    expect((await world.customerRow(created.id))["email_verified_at"]).toEqual(
      new Date(world.clock.now().getTime() - 5 * MINUTE),
    );
    // Login answers carry the flag too.
    const login = await http<{ customer: { emailVerified: boolean } }>(
      world.baseUrl,
      "POST",
      "/store/account/login",
      { body: { email, password: ACCOUNT_PASSWORD } },
    );
    expect(login.body.customer.emailVerified).toBe(true);
  });

  it("binds both fresh and used links to the same account", async () => {
    const email = "bound@example.test";
    const owner = await register(email);
    const other = await register("wrong-account@example.test");
    const { token } = await world.tokenMailTo(email);
    const signedOut = await world.post("/store/account/verify-email", { token });
    expect(signedOut.status).toBe(401);
    expect(
      (
        await world.post(
          "/store/account/verify-email",
          { token },
          {
            csrf: false,
            headers: { cookie: owner.cookie },
          },
        )
      ).status,
    ).toBe(403);
    const wrong = await world.verify(token, other.cookie);
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({
      code: "validation_failed",
      errors: [{ path: "token", code: "invalid_or_expired" }],
    });
    expect((await world.tokenRows(owner.id))[0]?.used_at).toBeNull();
    expect((await me(owner.cookie)).body.customer.emailVerified).toBe(false);
    expect((await world.verify(token, owner.cookie)).status).toBe(204);
    expect((await world.verify(token, other.cookie)).body).toEqual(wrong.body);
    expect((await me(other.cookie)).body.customer.emailVerified).toBe(false);
  });

  it("refuses a legacy used link even if it is consumed while verification waits, and allows resend", async () => {
    const email = "legacy-verification@example.test";
    const account = await register(email);
    const { token } = await world.tokenMailTo(email);
    const legacyAt = world.clock.now();
    const raced = await whileVerificationWaits(account, token, async (holder) => {
      await holder.query("update customer set email_verified_at = $2 where id = $1", [
        account.id,
        legacyAt,
      ]);
      await holder.query("update customer_auth_token set used_at = $2 where customer_id = $1", [
        account.id,
        legacyAt,
      ]);
    });
    expect(raced.status).toBe(400);
    expect((await world.verify(token, account.cookie)).body).toEqual(raced.body);
    expect((await me(account.cookie)).body.customer.emailVerified).toBe(false);
    expect(
      (await world.post(RESEND, undefined, { headers: { cookie: account.cookie } })).status,
    ).toBe(204);
    const resent = await world.tokenMailTo(email, 2);
    world.clock.advanceMinutes(1);
    expect((await world.verify(resent.token, account.cookie)).status).toBe(204);
    expect(await world.customerRow(account.id)).toMatchObject({
      email_verified_at: legacyAt,
      email_confirmed_in_session_at: world.clock.now(),
    });
    const exported = await http(world.baseUrl, "GET", "/store/account/data-export", {
      headers: { cookie: account.cookie },
    });
    expect(exported.status).toBe(200);
    expect(exported.body).toMatchObject({
      account: { emailConfirmedInSessionAt: world.clock.now().toISOString() },
    });
  });

  it("rechecks the token clock after acquiring the lock", async () => {
    const email = "expiry-during-verification@example.test";
    const account = await register(email);
    const { token } = await world.tokenMailTo(email);
    const [row] = await world.tokenRows(account.id);
    const expiresAt = new Date(world.clock.now().getTime() + MINUTE);
    await world.pool.query("update customer_auth_token set expires_at = $2 where id = $1", [
      row?.id,
      expiresAt,
    ]);
    const result = await whileVerificationWaits(account, token, async () => {
      world.clock.set(expiresAt);
    });
    expect(result.status).toBe(400);
    expect((await world.tokenRows(account.id))[0]?.used_at).toBeNull();
  });

  it("refuses a session that expires while verification waits for the customer lock", async () => {
    const email = "session-expiry-during-verification@example.test";
    const account = await register(email);
    const { token } = await world.tokenMailTo(email);
    const expiresAt = new Date(world.clock.now().getTime() + MINUTE);
    await world.pool.query("update customer_session set expires_at = $2 where customer_id = $1", [
      account.id,
      expiresAt,
    ]);
    const result = await whileVerificationWaits(account, token, () => {
      world.clock.set(expiresAt);
      return Promise.resolve();
    });
    expect(result.status).toBe(401);
    expect((await world.tokenRows(account.id))[0]?.used_at).toBeNull();
  });

  it("refuses the registrant after a queued password reset and lets the mailbox holder verify", async () => {
    const email = "reset-before-verification@example.test";
    const account = await register(email);
    const { token } = await world.tokenMailTo(email);

    expect((await world.requestReset(email)).status).toBe(202);
    const reset = await world.tokenMailTo(email, 2);
    // Both handlers queue behind the same lock, with the reset ahead of verification.
    const raced = await whileVerificationWaits(
      account,
      token,
      () => Promise.resolve(),
      () => world.confirmReset(reset.token),
    );
    expect(raced.status).toBe(401);
    // Both tokens were issued at the same clock instant, so their row order is not meaningful.
    const tokens = await world.tokenRows(account.id);
    expect(tokens.find((row) => row.purpose === "password_reset")?.used_at).toEqual(
      world.clock.now(),
    );
    expect(tokens.find((row) => row.purpose === "email_verification")?.used_at).toBeNull();
    expect((await world.customerRow(account.id)).email_confirmed_in_session_at).toBeNull();

    expect((await world.verify(token, account.cookie)).status).toBe(401);
    const mailboxHolder = await customerLoginCookie(world.baseUrl, email, NEW_PASSWORD);
    expect((await world.verify(token, mailboxHolder)).status).toBe(204);
    expect(
      (await world.tokenRows(account.id)).find((row) => row.purpose === "email_verification")
        ?.used_at,
    ).toEqual(world.clock.now());
  });

  it("refuses an expired link, a reset token, an unknown token and a link replaced by a resend with the one 400", async () => {
    const email = "slow-clicker@example.test";
    const created = await register(email);
    const first = (await world.tokenMailTo(email)).token;
    world.clock.advanceMinutes(1);
    const resent = await http(world.baseUrl, "POST", RESEND, {
      headers: { cookie: created.cookie },
    });
    expect(resent.status).toBe(204);
    const second = (await world.tokenMailTo(email, 2)).token;
    expect(second).not.toBe(first);

    const replaced = await world.verify(first, created.cookie);
    expect(replaced.status).toBe(400);
    expect(replaced.body).toMatchObject({
      code: "validation_failed",
      errors: [{ path: "token", code: "invalid_or_expired" }],
    });
    // The replaced link stays refused: used but the customer is not verified.
    await world.requestReset(email);
    const reset = (await world.tokenMailTo(email, 3)).token;
    expect((await world.verify(reset, created.cookie)).body).toEqual(replaced.body);
    expect((await world.verify("D".repeat(43), created.cookie)).body).toEqual(replaced.body);

    world.clock.advanceMinutes(AUTH_TOKEN_LIFETIME_MINUTES.email_verification);
    expect((await world.verify(second, created.cookie)).body).toEqual(replaced.body);
    expect((await world.customerRow(created.id))["email_verified_at"]).toBeNull();
  });

  it("resend: 409 already_verified once verified, at most 3 per hour per customer, 401 when signed out", async () => {
    const email = "resender@example.test";
    const created = await register(email);
    const resend = (cookie?: string) =>
      http<ProblemBody>(
        world.baseUrl,
        "POST",
        RESEND,
        cookie === undefined ? {} : { headers: { cookie } },
      );
    expect((await resend()).status).toBe(401);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await resend(created.cookie)).status).toBe(204);
    }
    const limited = await resend(created.cookie);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe(String(60 * 60));
    // A second session of the same customer shares the limit.
    const other = await customerLoginCookie(world.baseUrl, email, ACCOUNT_PASSWORD);
    expect((await resend(other)).status).toBe(429);

    const mails = await world.waitForMails(email, 4);
    const rows = await world.tokenRows(created.id);
    expect(rows).toHaveLength(4);
    const open = rows.filter((row) => row.used_at === null);
    expect(open).toHaveLength(1);
    // The immediate sends run concurrently, so the provider may accept the four mails in any order:
    // find the live link by its stored hash, not by its position.
    const live = mails.filter(
      (mail) => mail.token !== undefined && hashAuthToken(mail.token) === open[0]?.token_hash,
    );
    expect(live).toHaveLength(1);
    expect((await world.verify(live[0]?.token ?? "", created.cookie)).status).toBe(204);

    world.clock.advanceMinutes(61);
    const verified = await resend(created.cookie);
    expect(verified.status).toBe(409);
    expect(verified.body).toMatchObject({ code: "rule_violation", rule: "already_verified" });
  });

  it("two concurrent verifications with one link both answer 204 and verify once", async () => {
    const email = "double-click@example.test";
    const created = await register(email);
    const { token } = await world.tokenMailTo(email);
    const answers = await Promise.all([
      world.verify(token, created.cookie),
      world.verify(token, created.cookie),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([204, 204]);
    const [row] = await world.tokenRows(created.id);
    expect(row?.used_at).toEqual(world.clock.now());
  });

  it("deactivation ends the links still out: activating the customer again does not revive them", async () => {
    const email = "deactivated-later@example.test";
    const created = await register(email);
    const { token } = await world.tokenMailTo(email);
    const admin = (isActive: boolean) =>
      http(world.baseUrl, "PATCH", `/admin/customers/${created.id}`, { body: { isActive } });
    expect((await admin(false)).status).toBe(200);
    expect((await admin(true)).status).toBe(200);
    const cookie = await customerLoginCookie(world.baseUrl, email, ACCOUNT_PASSWORD);
    expect((await world.verify(token, cookie)).status).toBe(400);
    expect((await world.tokenRows(created.id)).every((row) => row.used_at !== null)).toBe(true);
  });
});
