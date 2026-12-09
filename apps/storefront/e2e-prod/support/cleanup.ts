import type { Diagnostics } from "./diagnostics.ts";
import { request, type APIRequestContext, type APIResponse } from "@playwright/test";
import { SafeStoreApi, type RequestOptions } from "./api.ts";
import { Ledger, object, type Identity, type RecordedOrder } from "./ledger.ts";
import { RateLimitError, withCleanupRetry } from "./rate-limit.ts";

export class CleanupFailure extends Error {}

/** Only the tag, operation and outcome codes are printable, including during standalone recovery. */
class CleanupApi {
  private readonly api: SafeStoreApi;
  private readonly label: string;

  constructor(api: SafeStoreApi, label: string) {
    this.api = api;
    this.label = label;
  }

  fetch(operation: string, path: string, options?: RequestOptions): Promise<APIResponse> {
    return withCleanupRetry(async () => {
      const prefix = `${this.label}: ${operation}`;
      try {
        const response = await this.api.fetch(path, options);
        process.stdout.write(`${prefix} ${String(response.status())}\n`);
        return response;
      } catch (error) {
        if (error instanceof RateLimitError) {
          process.stdout.write(
            `${prefix} 429 retry-after ${String(error.retryAfter ?? "unknown")}\n`,
          );
          throw error;
        }
        throw new CleanupFailure(`${prefix} request failed; details withheld.`);
      }
    });
  }

  async ensureSession(identity: Identity): Promise<void> {
    const me = await this.fetch("session", "/store/account/me");
    if (me.status() === 200) {
      const customer = object(
        (await readObject(me, this.api.diagnostics, "GET", "/store/account/me"))["customer"],
      );
      if (customer["email"] === identity.email) return;
    } else if (me.status() !== 401) {
      throw new CleanupFailure(`${this.label}: session check HTTP ${String(me.status())}.`);
    }
    const response = await this.fetch("login", "/store/account/login", {
      method: "POST",
      data: { email: identity.email, password: identity.password },
    });
    if (response.status() !== 200)
      throw new CleanupFailure(`${this.label}: login HTTP ${String(response.status())}.`);
  }
}

async function readObject(
  response: APIResponse,
  diagnostics?: Diagnostics,
  method?: string,
  url?: string,
): Promise<Record<string, unknown>> {
  try {
    return object((await response.json()) as unknown);
  } catch (error) {
    diagnostics?.record({
      kind: "failure",
      step: "fixture teardown",
      method,
      url,
      status: response.status(),
      error,
    });
    throw new CleanupFailure("Cleanup received an invalid response; body withheld.");
  }
}

async function withContext<T>(
  baseURL: string,
  session: APIRequestContext | undefined,
  action: (context: APIRequestContext) => Promise<T>,
): Promise<T> {
  if (session) return action(session);
  const context = await request.newContext({ baseURL });
  try {
    return await action(context);
  } finally {
    await context.dispose();
  }
}

export async function cancelOrder(
  ledger: Ledger,
  baseURL: string,
  order: RecordedOrder,
  session?: APIRequestContext,
  diagnostics?: Diagnostics,
): Promise<void> {
  const stored = ledger.orders.find((entry) => entry.id === order.id);
  if (!stored || stored.number !== order.number)
    throw new CleanupFailure("Refusing cancellation of an untracked order.");
  if (stored.status === "paid-retained") return;
  const payment = ledger.payments.find((entry) => entry.orderId === stored.id);
  if (
    payment &&
    (payment.mode === "human" ||
      ["creating", "uncertain", "processing", "paid"].includes(payment.state))
  ) {
    ledger.updatePayment({ residual: "operator_review_required" });
    throw new CleanupFailure(
      "Payment may still collect; no cancellation or retry attempted. Operator review required.",
    );
  }
  const intent = ledger.checkouts.find((entry) => entry.id === stored.id);
  const identity = ledger.accounts.find((entry) =>
    stored.access === "customer"
      ? entry.id === stored.identityId
      : entry.email === intent?.data["email"],
  );
  await withContext(baseURL, session, async (context) => {
    const api = new CleanupApi(
      new SafeStoreApi(context, baseURL, ledger, diagnostics),
      `order ${identity?.tag ?? "tracked"}`,
    );
    if (stored.access === "customer") {
      if (!identity) throw new CleanupFailure("Tracked customer order has no recorded owner.");
      await api.ensureSession(identity);
    }
    const guest = stored.access === "guest";
    const path = guest
      ? "/store/orders"
      : `/store/account/orders/${encodeURIComponent(stored.number)}`;
    const data = guest ? { number: stored.number, accessToken: stored.accessToken } : undefined;
    const read = async () => {
      const response = await api.fetch(
        "lookup",
        guest ? `${path}/lookup` : path,
        guest ? { method: "POST", data } : {},
      );
      if (response.status() !== 200)
        throw new CleanupFailure(`Order lookup HTTP ${String(response.status())}.`);
      return (
        await readObject(
          response,
          diagnostics,
          guest ? "POST" : "GET",
          guest ? `${path}/lookup` : path,
        )
      )["status"];
    };
    const current = await read();
    if (current !== "cancelled") {
      if (current !== "awaiting_payment")
        throw new CleanupFailure(
          "Cleanup refuses a tracked order outside awaiting_payment; operator investigation required.",
        );
      const response = await api.fetch("cancel", `${path}/cancel`, {
        method: "POST",
        ...(data ? { data } : {}),
      });
      if (response.status() !== 200)
        throw new CleanupFailure(`Order cancellation HTTP ${String(response.status())}.`);
      if ((await read()) !== "cancelled")
        throw new CleanupFailure("Order cancellation was not confirmed.");
    }
    ledger.cancelled(stored.id);
    if (payment)
      ledger.updatePayment({ residual: "local_invalidation_job_pending_remote_confirmation" });
  });
}

export async function cleanupAccount(
  ledger: Ledger,
  baseURL: string,
  identity: Identity,
  session?: APIRequestContext,
  diagnostics?: Diagnostics,
): Promise<void> {
  const account = ledger.accounts.find((entry) => entry.id === identity.id);
  if (!account) throw new CleanupFailure("Refusing erasure of an untracked account.");
  if (["reserved", "deleted", "rejected"].includes(account.state)) return;
  if (account.pendingPassword)
    throw new CleanupFailure(
      `account ${account.tag}: password transition outcome uncertain; retain ledger for operator investigation, never guess credentials.`,
    );
  const intended = ledger.checkouts.filter((entry) => entry.identityId === account.id);
  if (
    intended.some((entry) => entry.state === "pending") ||
    ledger.orders.some(
      (order) =>
        order.status !== "cancelled" &&
        (order.identityId === account.id || intended.some((intent) => intent.id === order.id)),
    )
  ) {
    throw new CleanupFailure(`account ${account.tag}: erasure blocked by unresolved checkout.`);
  }
  await withContext(baseURL, session, async (context) => {
    const api = new CleanupApi(
      new SafeStoreApi(context, baseURL, ledger, diagnostics),
      `account ${account.tag}`,
    );
    await api.ensureSession(account);
    if (account.originalPassword && account.password !== account.originalPassword) {
      ledger.beginPasswordChange(account.id, account.password, account.originalPassword);
      const restored = await api.fetch("restore-password", "/store/account/change-password", {
        method: "POST",
        data: { currentPassword: account.password, newPassword: account.originalPassword },
      });
      if (restored.status() !== 204)
        throw new CleanupFailure(
          `account ${account.tag}: password restore not confirmed; retain ledger.`,
        );
    }
    const credential = ledger.accounts.find((entry) => entry.id === account.id);
    if (!credential || credential.pendingPassword)
      throw new CleanupFailure("Unconfirmed cleanup credential.");
    ledger.accountState(account.id, "deleting");
    const response = await api.fetch("delete", "/store/account/delete", {
      method: "POST",
      data: { password: credential.password, confirm: true },
    });
    if (response.status() === 204) {
      ledger.accountState(account.id, "deleted");
      return;
    }
    ledger.accountState(account.id, "registered");
    throw new CleanupFailure(
      `account ${account.tag}: erasure HTTP ${String(response.status())}. Retry cleanup explicitly after any mail_sending lease clears; keep the private ledger.`,
    );
  });
}

export async function cleanupLedger(
  ledger: Ledger,
  baseURL: string,
  session?: APIRequestContext,
  diagnostics?: Diagnostics,
): Promise<void> {
  await withContext(baseURL, session, async (context) => {
    const failures: string[] = [];
    const recordFailure = (error: unknown) => {
      diagnostics?.record({ kind: "failure", step: "fixture teardown", error });
      failures.push(
        error instanceof CleanupFailure || error instanceof RateLimitError
          ? error.message
          : "Cleanup operation failed; inspect the private ledger.",
      );
    };
    for (const order of ledger.orders.filter(
      (entry) => !["cancelled", "paid-retained"].includes(entry.status),
    )) {
      await cancelOrder(ledger, baseURL, order, context, diagnostics).catch(recordFailure);
    }
    for (const account of ledger.accounts) {
      await cleanupAccount(ledger, baseURL, account, context, diagnostics).catch(recordFailure);
    }
    if (failures.length)
      throw new CleanupFailure(`Production smoke cleanup incomplete. ${failures.join("\n")}`);
    ledger.assertComplete();
  });
}
