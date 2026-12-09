import type { Diagnostics } from "./diagnostics.ts";
import { configureTouch } from "./mobile.ts";
import { assertTestPaymentOrigin } from "./privacy-policy.ts";
import {
  expect,
  type Browser,
  type BrowserContext,
  type Route,
  type APIResponse,
} from "@playwright/test";
import { AdminJournal } from "./admin-journal.ts";
import {
  assertAdminRead,
  assertAdminWrite,
  isBrowserCancelledRead,
  isRetryableAdminShellRead,
  principal,
  scopeDashboardCounter,
  UUID,
  type AdminCapability,
  type AdminOwnedOrder,
  type AdminPrincipal,
  type Money,
} from "./admin-policy.ts";
import {
  closeAdminContext,
  loadAdminState,
  openAdminContext,
  privateAdminFailure,
} from "./admin-state.ts";
import { Ledger, object } from "./ledger.ts";
import { safeURL } from "./runtime.ts";
import { RETRYABLE_TRANSPORT, transportClass } from "./transport-class.ts";

export const ABSENT_ADMIN = "Admin state absent: run the manual headed admin login helper.";
export const EXPIRED_ADMIN = "Admin session expired (401): repeat manual headed sign-in.";
export class AdminUnavailable extends Error {}

export async function adminSessionResponse(
  context: BrowserContext,
  baseURL: string,
  diagnostics?: Diagnostics,
): Promise<APIResponse> {
  const url = `${baseURL}/admin/auth/me`;
  try {
    const response = await context.request.get(url, {
      maxRedirects: 0,
      maxRetries: 0,
      timeout: 30_000,
    });
    if (response.status() !== 200)
      diagnostics?.record({
        kind: "http-response",
        step: "fixture setup",
        method: "GET",
        url,
        status: response.status(),
      });
    return response;
  } catch (error) {
    diagnostics?.record({
      kind: "request-failed",
      step: "fixture setup",
      method: "GET",
      url,
      error,
      guardRule: "transport",
    });
    throw privateAdminFailure();
  }
}

export async function adminSessionPrincipal(
  response: APIResponse,
  baseURL: string,
  diagnostics?: Diagnostics,
): Promise<AdminPrincipal> {
  try {
    return principal((await response.json()) as unknown);
  } catch (error) {
    diagnostics?.record({
      kind: "failure",
      step: "fixture setup",
      method: "GET",
      url: `${baseURL}/admin/auth/me`,
      status: response.status(),
      error,
    });
    throw privateAdminFailure();
  }
}

export function money(value: unknown): Money {
  const parsed = object(value);
  if (
    !Number.isSafeInteger(parsed["amount"]) ||
    Number(parsed["amount"]) < 0 ||
    !/^[A-Z]{3}$/.test(String(parsed["currency"]))
  )
    throw new Error("Invalid financial facts; contents withheld.");
  return { amount: Number(parsed["amount"]), currency: String(parsed["currency"]) };
}
function equalMoney(a: Money, b: Money): boolean {
  return a.amount === b.amount && a.currency === b.currency;
}
export function bindOwnedOrder(ledger: Ledger, number: string, value: unknown): AdminOwnedOrder {
  if (!ledger.orders.some((entry) => entry.number === number))
    throw new Error("Admin order binding requires current ledger ownership.");
  const list = object(value);
  if (!Array.isArray(list["items"])) throw new Error("Invalid admin order list.");
  const matches = list["items"]
    .map((entry: unknown) => object(entry))
    .filter((entry) => entry["number"] === number);
  if (matches.length !== 1) throw new Error("Admin order association is absent or ambiguous.");
  const match = matches[0];
  if (!match || !UUID.test(String(match["id"])))
    throw new Error("Invalid admin order association.");
  return {
    id: String(match["id"]),
    number,
    status: String(match["status"]),
    paymentMethod: typeof match["paymentMethod"] === "string" ? match["paymentMethod"] : null,
    total: money(match["total"]),
    shipmentCount: -1,
  };
}

export class AdminHarness {
  private ownedOrders: readonly AdminOwnedOrder[] = [];
  get orders(): readonly AdminOwnedOrder[] {
    return this.ownedOrders;
  }
  private capability: AdminCapability | undefined;
  private journal: AdminJournal | undefined;
  private failures = 0;
  private rateLimited = false;
  private assertActive(): void {
    if (this.rateLimited)
      throw new Error("Admin rate limited; stop this run before further traffic.");
  }
  private checkStatus(status: number): void {
    if (status === 429) {
      this.rateLimited = true;
      throw new Error("Admin rate limited; stop this run before further traffic.");
    }
  }
  private inFlight = new Set<Promise<void>>();
  constructor(
    readonly context: BrowserContext,
    readonly baseURL: string,
    public ledger: Ledger,
    readonly who: AdminPrincipal,
    readonly qaEmail: string,
    readonly diagnostics?: Diagnostics,
  ) {}
  adoptLedger(ledger: Ledger): void {
    if (ledger.path !== this.ledger.path || this.journal || this.orders.length)
      throw new Error("Admin context cannot adopt a different run.");
    this.ledger = ledger;
  }
  async install(): Promise<void> {
    await this.context.route("**/*", async (route) => {
      const task = this.route(route);
      this.inFlight.add(task);
      try {
        await task;
      } finally {
        this.inFlight.delete(task);
      }
    });
    await this.context.routeWebSocket(/.*/, (socket) => {
      this.failures++;
      this.diagnostics?.record({
        kind: "refused-request",
        step: "websocket",
        method: "GET",
        url: socket.url(),
        guardRule: "websocket",
      });
      socket.close();
    });
    this.context.on("page", (page) => {
      page.on("console", (message) => {
        if (message.type() === "error") this.failures++;
      });
      page.on("pageerror", () => {
        this.failures++;
      });
      page.on("requestfailed", (request) => {
        // A reload or navigation cancels the previous page's in-flight reads (WebKit reports
        // "cancelled", Chromium net::ERR_ABORTED); that is not a failure of the admin.
        if (isBrowserCancelledRead(request.method(), request.failure()?.errorText)) return;
        this.failures++;
      });
      page.on("response", (response) => {
        if (response.status() >= 400) this.failures++;
      });
      page.on("download", () => {
        this.failures++;
      });
    });
  }
  async get(path: string): Promise<Record<string, unknown>> {
    try {
      this.assertActive();
      assertAdminRead(this.baseURL, path, this.who, this.orders, [
        this.qaEmail,
        ...this.ledger.accounts.map((account) => account.email),
      ]);
    } catch (error) {
      this.diagnostics?.record({
        kind: "guard",
        step: "api request",
        error,
        method: "GET",
        url: path,
        guardRule: "admin-scope",
      });
      throw error;
    }
    return this.guardedGet(path);
  }
  private async guardedGet(path: string): Promise<Record<string, unknown>> {
    let status: number | undefined;
    try {
      const response = await this.context.request.get(`${this.baseURL}${path}`, {
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 30_000,
      });
      status = response.status();
      if (response.status() >= 400)
        this.diagnostics?.record({
          kind: "request-failed",
          step: "api request",
          method: "GET",
          url: path,
          status: response.status(),
        });
      this.checkStatus(response.status());
      if (response.status() === 401) throw new AdminUnavailable(EXPIRED_ADMIN);
      if (response.status() !== 200)
        throw new Error("Admin passive request failed; details withheld.");
      return object((await response.json()) as unknown);
    } catch (error) {
      this.diagnostics?.record({
        kind: "failure",
        step: "api request",
        error,
        method: "GET",
        url: path,
        status,
        guardRule: status === undefined ? "transport" : undefined,
      });
      if (error instanceof AdminUnavailable) throw error;
      throw new Error("Admin passive request failed; details withheld.", { cause: error });
    }
  }
  async ownOrder(number: string): Promise<AdminOwnedOrder> {
    if (!this.ledger.orders.some((entry) => entry.number === number))
      throw new Error("Unowned order refused before lookup.");
    const binding = bindOwnedOrder(
      this.ledger,
      number,
      await this.get(`/admin/orders?q=${encodeURIComponent(number)}&limit=100`),
    );
    this.ownedOrders = [...this.orders.filter((entry) => entry.number !== number), binding];
    const detail = await this.get(`/admin/orders/${binding.id}`);
    if (
      detail["id"] !== binding.id ||
      detail["number"] !== number ||
      !equalMoney(money(detail["total"]), binding.total) ||
      !Array.isArray(detail["shipments"])
    )
      throw new Error("Admin owned order detail differs from its unique binding.");
    const order = {
      ...binding,
      status: String(detail["status"]),
      paymentMethod: typeof detail["paymentMethod"] === "string" ? detail["paymentMethod"] : null,
      shipmentCount: detail["shipments"].length,
    };
    this.ownedOrders = this.orders.map((entry) => (entry.number === number ? order : entry));
    return order;
  }
  async arm(capability: AdminCapability): Promise<void> {
    this.assertActive();
    if (this.capability) throw new Error("An admin action is already armed.");
    if (capability.kind === "edit-draft" || capability.kind === "delete-draft") {
      const created = this.journal?.entries.find(
        (entry) =>
          entry.operation.kind === "create-draft" &&
          entry.state === "confirmed" &&
          entry.resourceId === capability.id,
      );
      if (!created) throw new Error("Draft action requires this run's confirmed creation.");
      const product = await this.get(`/admin/products/${capability.id}`);
      if (
        product["status"] !== "draft" ||
        product["publishedAt"] !== null ||
        product["slug"] !== capability.tag
      )
        throw new Error("Admin draft action refuses an existing or published product.");
    }
    if (
      capability.kind === "refund" ||
      capability.kind === "cancel-cod" ||
      capability.kind === "cancel-refunded"
    ) {
      const current = await this.ownOrder(capability.order.number);
      if (
        current.id !== capability.order.id ||
        current.status !== capability.order.status ||
        !equalMoney(current.total, capability.order.total)
      )
        throw new Error("Owned order changed before admin action.");
      if (capability.kind === "refund") {
        assertTestPaymentOrigin("admin-refund", this.baseURL);
        const recorded = this.ledger.orders.find((entry) => entry.number === current.number);
        const attempt = this.ledger.payments.find((entry) => entry.orderId === recorded?.id);
        if (
          !attempt ||
          attempt.mode !== "human" ||
          attempt.state !== "paid" ||
          attempt.paymentId !== capability.paymentId
        )
          throw new Error("Refund requires this run's confirmed human TEST payment.");
        const payments = await this.get(`/admin/orders/${current.id}/payments`);
        const items = payments["items"];
        if (!Array.isArray(items)) throw new Error("Invalid owned payment list.");
        const payment = items
          .map((item: unknown) => object(item))
          .find((item) => item["id"] === capability.paymentId);
        if (
          !payment ||
          payment["status"] !== "succeeded" ||
          !equalMoney(money(payment["amount"]), current.total)
        )
          throw new Error("Refund requires the current owned succeeded payment.");
        const refundable = money(payment["refundableAmount"]);
        if (
          capability.amount.currency !== refundable.currency ||
          capability.amount.amount > refundable.amount
        )
          throw new Error("Refund exceeds the current refundable amount.");
      } else if (capability.kind === "cancel-refunded") {
        const refund = this.journal?.entries.find(
          (entry) =>
            entry.operation.kind === "refund" &&
            entry.operation.order.id === current.id &&
            entry.state === "confirmed" &&
            equalMoney(entry.operation.amount, current.total),
        );
        if (
          !refund ||
          current.paymentMethod !== "monobank" ||
          current.status !== "paid" ||
          current.shipmentCount !== 0
        )
          throw new Error(
            "Cleanup cancellation requires this run's confirmed full TEST refund and no shipment.",
          );
        const payments = await this.get(`/admin/orders/${current.id}/payments`);
        if (!Array.isArray(payments["items"])) throw new Error("Invalid payment list.");
        const succeeded = payments["items"]
          .map((item: unknown) => object(item))
          .filter((item) => item["status"] === "succeeded");
        if (
          succeeded.length !== 1 ||
          succeeded.some(
            (item) =>
              !equalMoney(money(item["refundedAmount"]), current.total) ||
              money(item["refundableAmount"]).amount !== 0 ||
              !Array.isArray(item["refunds"]) ||
              item["refunds"].some((row: unknown) => object(row)["status"] !== "succeeded"),
          )
        )
          throw new Error("Unsettled or partial refund refuses paid-order cleanup.");
      } else if (
        current.paymentMethod !== "cod" ||
        current.status !== "awaiting_payment" ||
        current.shipmentCount !== 0
      )
        throw new Error("Only an unpaid owned COD order without a waybill can be cancelled.");
    }
    this.journal ??= new AdminJournal(this.ledger.path, this.baseURL);
    this.capability = capability;
  }
  get createdDraftId(): string | undefined {
    return this.journal?.entries.find(
      (entry) => entry.operation.kind === "create-draft" && entry.state === "confirmed",
    )?.resourceId;
  }
  get refundId(): string | undefined {
    return this.journal?.entries.find((entry) => entry.operation.kind === "refund")?.resourceId;
  }
  async confirmRefund(): Promise<boolean> {
    const entry = this.journal?.entries.find((entry) => entry.operation.kind === "refund");
    if (!entry || entry.operation.kind !== "refund" || !entry.resourceId) return false;
    if (entry.state === "confirmed") return true;
    const operation = entry.operation;
    const list = await this.get(`/admin/orders/${operation.order.id}/payments`);
    if (!Array.isArray(list["items"])) throw new Error("Invalid payment reconciliation.");
    const payment = list["items"]
      .map((item: unknown) => object(item))
      .find((item) => item["id"] === operation.paymentId);
    if (!payment || !Array.isArray(payment["refunds"]))
      throw new Error("Missing owned refund reconciliation.");
    const row = payment["refunds"]
      .map((row: unknown) => object(row))
      .find((row) => row["id"] === entry.resourceId);
    if (!row || !equalMoney(money(row["amount"]), operation.amount))
      throw new Error("Refund receipt changed.");
    if (row["status"] !== "succeeded") return false;
    this.journal?.confirm(entry.id, entry.resourceId);
    return true;
  }
  async finish(): Promise<void> {
    await Promise.all([...this.inFlight]);
    this.journal?.close();
    if (this.failures)
      throw new Error("Admin browser guard or passive page checks failed; details withheld.");
  }
  private async fetchRead(route: Route, url: URL, method: string): Promise<APIResponse> {
    const options = { url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 30_000 };
    try {
      return await route.fetch(options);
    } catch (error) {
      // Seen live on WebKit: a reused connection resets before any response while loading an SPA file.
      if (
        !isRetryableAdminShellRead(method, url) ||
        !RETRYABLE_TRANSPORT.includes(transportClass(error))
      )
        throw error;
      this.diagnostics?.record({
        kind: "request-failed",
        step: "browser request",
        error,
        method,
        url: url.href,
        guardRule: "transport",
      });
      return route.fetch(options);
    }
  }
  private async route(route: Route): Promise<void> {
    let status: number | undefined;
    let transported = false;
    try {
      this.assertActive();
      const req = route.request();
      let url = safeURL(this.baseURL, req.url());
      const method = req.method();
      let action: string | undefined;
      const capability = this.capability;
      if (method === "GET" && /^\/admin-ui(?:\/|$)/.test(url.pathname)) {
        if (
          url.pathname.includes("/orders/") &&
          !this.orders.some((order) => url.pathname === `/admin-ui/orders/${order.id}`)
        )
          throw new Error("Unowned detail document.");
        if (/\/customers\//.test(url.pathname))
          throw new Error("Customer detail documents excluded.");
      } else if (
        method === "GET" &&
        /^\/media\/[A-Za-z0-9_./-]+$/.test(url.pathname) &&
        !url.search
      ) {
        // Same-origin previews only; no optimizer or foreign image origin.
      } else if (method === "GET") {
        url = scopeDashboardCounter(this.baseURL, url.href, req.frame().url(), this.qaEmail);
        assertAdminRead(this.baseURL, url.href, this.who, this.orders, [
          this.qaEmail,
          ...this.ledger.accounts.map((account) => account.email),
        ]);
      } else {
        if (!capability || url.search) throw new Error("No armed admin action.");
        assertAdminWrite(
          this.who,
          capability,
          method,
          url.pathname,
          req.postData() ? (req.postDataJSON() as unknown) : undefined,
          {
            "x-fluxkit-csrf": (await req.headerValue("x-fluxkit-csrf")) ?? "",
            "idempotency-key": (await req.headerValue("idempotency-key")) ?? "",
          },
        );
        action = this.journal?.begin(capability);
        if (!action) throw new Error("Admin write requires durable journal.");
        this.capability = undefined;
      }
      transported = true;
      const response = await this.fetchRead(route, url, method);
      status = response.status();
      if (status >= 400)
        this.diagnostics?.record({
          kind: "request-failed",
          step: "browser request",
          method: req.method(),
          url: req.url(),
          status,
        });
      this.checkStatus(response.status());
      if (response.status() >= 300 && response.status() < 400)
        throw new Error("Admin redirects refused.");
      if (action) {
        if (![200, 201, 202, 204].includes(response.status()))
          throw new Error("Admin operation unconfirmed.");
        let resourceId: string | undefined;
        if (capability?.kind === "create-draft") {
          const created = object((await response.json()) as unknown);
          if (
            !UUID.test(String(created["id"])) ||
            created["slug"] !== capability.tag ||
            created["status"] !== "draft" ||
            created["publishedAt"] !== null
          )
            throw new Error("Draft creation returned unexpected ownership facts.");
          resourceId = String(created["id"]);
        }
        if (capability?.kind === "refund") {
          const result = object((await response.json()) as unknown);
          const refund = object(result["refund"]);
          if (
            !UUID.test(String(refund["id"])) ||
            !equalMoney(money(refund["amount"]), capability.amount)
          )
            throw new Error("Refund response differs from the armed operation.");
          this.journal?.observed(action, String(refund["id"]));
          // A processing/unknown business outcome keeps the durable claim: never submit another refund.
          if (refund["status"] === "succeeded") this.journal?.confirm(action, String(refund["id"]));
        } else this.journal?.confirm(action, resourceId);
      }
      await route.fulfill({ response });
    } catch (error) {
      this.diagnostics?.record({
        kind: transported ? "request-failed" : "refused-request",
        step: "browser request",
        error,
        method: route.request().method(),
        url: route.request().url(),
        status,
        guardRule: transported ? "transport" : "admin-scope",
      });
      this.failures++;
      await route.abort("blockedbyclient").catch(() => {
        this.failures++;
      });
    }
  }
}

/** A separate guarded cookie jar; opaque state is never passed to the provider browser. */
export async function readOwnPaidOrder(
  browser: Browser,
  baseURL: string,
  ledger: Ledger,
  orderNumber: string,
  paymentId: string,
  expectedMoney: Money,
  diagnostics?: Diagnostics,
): Promise<{ available: boolean; reason?: string; status?: string; refundableAmount?: Money }> {
  let context: BrowserContext | undefined;
  let admin: AdminHarness | undefined;
  try {
    const state = loadAdminState();
    if (!state) {
      diagnostics?.precondition(ABSENT_ADMIN);
      return { available: false, reason: ABSENT_ADMIN };
    }
    context = await openAdminContext(browser, {
      baseURL,
      storageState: state,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    configureTouch(context, false);
    diagnostics?.observeContext(context, baseURL);
    const response = await adminSessionResponse(context, baseURL, diagnostics);
    if (response.status() === 401) {
      diagnostics?.precondition(EXPIRED_ADMIN);
      return { available: false, reason: EXPIRED_ADMIN };
    }
    if (response.status() !== 200) throw privateAdminFailure();
    const who = await adminSessionPrincipal(response, baseURL, diagnostics);
    if (who.role === "viewer" || !who.permissions.includes("orders.read"))
      return { available: false, reason: "Admin role lacks this area permission." };
    admin = new AdminHarness(context, baseURL, ledger, who, "", diagnostics);
    await admin.install();
    await context.addInitScript((origin: string) => {
      if (location.origin === origin) localStorage.setItem("fluxkit.admin.uiLocale", "en");
    }, baseURL);
    const order = await admin.ownOrder(orderNumber);
    const list = await admin.get(`/admin/orders/${order.id}/payments`);
    if (!Array.isArray(list["items"])) throw new Error("Invalid owned payment list.");
    const payment = list["items"]
      .map((entry: unknown) => object(entry))
      .find((entry) => entry["id"] === paymentId);
    if (
      order.status !== "paid" ||
      !equalMoney(order.total, expectedMoney) ||
      !payment ||
      payment["status"] !== "succeeded" ||
      !equalMoney(money(payment["amount"]), expectedMoney)
    )
      throw privateAdminFailure();
    const refundableAmount = money(payment["refundableAmount"]);
    const config = await admin.get("/admin/config");
    const currencies = config["supportedCurrencies"];
    if (!Array.isArray(currencies)) throw privateAdminFailure();
    const currency = currencies
      .map((row: unknown) => object(row))
      .find((row) => row["code"] === expectedMoney.currency);
    const exponent = currency?.["exponent"];
    if (
      typeof exponent !== "number" ||
      !Number.isSafeInteger(exponent) ||
      exponent < 0 ||
      exponent > 6
    )
      throw privateAdminFailure();
    const formatted = (value: Money) => {
      const digits = String(value.amount).padStart(exponent + 1, "0");
      const decimal =
        exponent === 0 ? digits : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
      return new Intl.NumberFormat("en", {
        style: "currency",
        currency: value.currency,
        minimumFractionDigits: exponent,
        maximumFractionDigits: exponent,
      }).format(decimal as `${number}`);
    };
    const page = await context.newPage();
    await page.goto(`${baseURL}/admin-ui/orders/${order.id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: `Order ${orderNumber}`, exact: true }),
    ).toBeVisible();
    const panel = page.locator(`article[aria-labelledby="payment-${paymentId}"]`);
    await expect(panel).toBeVisible();
    for (const [label, expected] of [
      ["Status", "Paid"],
      ["Amount", formatted(expectedMoney)],
      ["Can still be refunded", formatted(refundableAmount)],
    ]) {
      await expect(
        panel
          .locator("dt")
          .filter({ hasText: new RegExp(`^${label ?? ""}$`) })
          .locator("..")
          .locator("dd"),
      ).toHaveText(expected ?? "");
    }
    return { available: true, status: "paid", refundableAmount };
  } catch (error) {
    diagnostics?.record({ kind: "failure", step: "scenario", error });
    throw privateAdminFailure();
  } finally {
    try {
      await admin?.finish();
    } catch {
      await Promise.reject(privateAdminFailure());
    } finally {
      await closeAdminContext(context);
    }
  }
}
