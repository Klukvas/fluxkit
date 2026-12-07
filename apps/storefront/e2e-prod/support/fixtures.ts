import {
  test as base,
  expect,
  type BrowserContext,
  type Request,
  type Route,
} from "@playwright/test";
import { approveMaintenance, captureMaintenance } from "./account-guards.ts";
import { SafeStoreApi } from "./api.ts";
import { cleanupLedger } from "./cleanup.ts";
import { configureTouch } from "./mobile.ts";
import {
  approveAccountWrite,
  approveContact,
  approveCheckoutAddress,
  approvedIdentity,
  approvedWriteRoute,
  approveOrderWrite,
} from "./guards.ts";
import {
  Ledger,
  object,
  type CheckoutIntent,
  type Identity,
  type RecordedOrder,
} from "./ledger.ts";
import { rateLimitError, withCleanupRetry } from "./rate-limit.ts";
import {
  isPaymentPath,
  isPrivatePath,
  requestSummary,
  runtime,
  safeURL,
  type Runtime,
} from "./runtime.ts";

export { expect };

function retryablePublicDocument(request: Request, url: URL): boolean {
  if (
    request.method() !== "GET" ||
    url.search ||
    request.resourceType() !== "document" ||
    !request.isNavigationRequest() ||
    request.postDataBuffer() !== null
  )
    return false;
  // Audited SSR reads only; catalog/category/search can write stale-hit search sync work.
  const publicRoute =
    /^\/(?:uk|en)(?:\/(?:p\/[a-z0-9]+(?:-[a-z0-9]+)*|cart|checkout|account\/(?:login|register)|legal\/(?:privacy|terms|cookies)|delivery-and-payment|returns|faq|about|size-guide|contacts))?$/;
  if (!publicRoute.test(url.pathname)) return false;
  try {
    const frame = request.frame();
    return frame === frame.page().mainFrame();
  } catch {
    // Early navigations may have no frame yet. Refuse retry; retain the original fetch failure.
    return false;
  }
}

type TransportClass =
  | "ECONNRESET"
  | "EPIPE"
  | "SOCKET_HANG_UP"
  | "ECONNREFUSED"
  | "TIMEOUT"
  | "RESPONSE_BODY"
  | "OTHER";

function transportClass(error: unknown): TransportClass {
  if (!(error instanceof Error)) return "OTHER";
  const firstLine = (error.message.split("\n")[0] ?? "").replace(/^route\.fetch: /, "");
  if (/\bETIMEDOUT\b|Timeout \d+ms exceeded/.test(firstLine)) return "TIMEOUT";
  // Playwright 1.64.1 buffers the body before fetch resolves. Its response log marks
  // received headers even when a compressed-body reset rejects with a raw socket error.
  if (/^\s*(?:-\s*)?← \d{3}(?:\s|$)/m.test(error.message)) return "RESPONSE_BODY";
  if (/^(?:(?:read|write|connect) )?ECONNRESET\b/.test(firstLine)) return "ECONNRESET";
  if (/^(?:write )?EPIPE\b/.test(firstLine)) return "EPIPE";
  if (/^socket hang up(?:\s|$)/.test(firstLine)) return "SOCKET_HANG_UP";
  if (/^(?:connect )?ECONNREFUSED\b/.test(firstLine)) return "ECONNREFUSED";
  return "OTHER";
}

class BrowserTransportFailure extends Error {
  readonly classification: TransportClass;
  readonly retryable: boolean;

  constructor(error: unknown, method: string, url: URL, image: boolean, document: boolean) {
    const classification = transportClass(error);
    super(
      image && classification === "TIMEOUT"
        ? "Image transport timed out; no retry was attempted."
        : "Browser transport failed; details withheld.",
      { cause: error },
    );
    this.classification = classification;
    this.retryable =
      ((["GET", "HEAD"].includes(method) &&
        !url.search &&
        /^\/_next\/static\/.*[^/]$/.test(url.pathname)) ||
        document) &&
      ["ECONNRESET", "EPIPE", "SOCKET_HANG_UP"].includes(classification);
  }
}

function browserCancelledRead(route: Route): boolean {
  const request = route.request();
  return (
    ["GET", "HEAD"].includes(request.method()) &&
    ["net::ERR_ABORTED", "cancelled", "Load request cancelled"].includes(
      request.failure()?.errorText ?? "",
    )
  );
}

export class SmokeFixture {
  readonly api: SafeStoreApi;
  readonly ledger: Ledger;
  readonly baseURL: string;
  private readonly config: Runtime;
  private readonly context: BrowserContext;
  private activeIdentity: Identity | undefined;
  private captureIdentity: Identity | undefined;
  private checkoutListener: ((order: RecordedOrder) => void) | undefined;
  private rejectCheckout: ((error: Error) => void) | undefined;
  private rateLimit: Error | undefined;
  private checkoutHoldMs = 0;
  private capturePlacementStarted = false;
  private violations: string[] = [];
  private routeFailures: string[] = [];
  private inFlight = new Set<Promise<void>>();

  constructor(context: BrowserContext, config: Runtime, runId: string) {
    this.context = context;
    this.config = config;
    this.baseURL = config.baseURL;
    this.ledger = new Ledger(config, undefined, runId);
    this.api = new SafeStoreApi(context.request, config.baseURL, this.ledger);
  }

  identity(label: string): Identity {
    return this.ledger.identity(label, this.config.emailTemplate);
  }

  async install({ demoNoticeSeen = true }: { demoNoticeSeen?: boolean } = {}): Promise<void> {
    if (demoNoticeSeen)
      await this.context.addInitScript((origin: string) => {
        if (window.location.origin === origin)
          window.localStorage.setItem("fluxkit_demo_notice_seen", "true");
      }, this.baseURL);
    // Context routing is in place before the first page exists, including a popup's very first request.
    await this.context.route("**/*", async (route) => {
      const operation = this.guardedRoute(route);
      this.inFlight.add(operation);
      try {
        await operation;
      } finally {
        this.inFlight.delete(operation);
      }
    });
    await this.context.routeWebSocket(/.*/, (socket) => {
      this.violations = [
        ...this.violations,
        `WebSocket blocked: ${requestSummary("GET", this.baseURL, socket.url())}`,
      ];
      socket.close();
    });
  }

  async register(identity: Identity): Promise<void> {
    const response = await this.api.fetch("/store/account/register", {
      method: "POST",
      data: {
        email: identity.email,
        password: identity.password,
        firstName: identity.firstName,
        lastName: identity.lastName,
        phone: identity.phone,
      },
    });
    if (response.status() !== 201)
      throw new Error(
        `Smoke registration failed: HTTP ${String(response.status())}; details withheld.`,
      );
    this.activeIdentity = identity;
  }

  async rotatePassword(
    identity: Identity,
    newPassword: string,
    action: () => Promise<unknown>,
  ): Promise<Identity> {
    this.ledger.beginPasswordChange(identity.id, identity.password, newPassword);
    await action();
    await this.settle();
    const updated = this.ledger.accounts.find((entry) => entry.id === identity.id);
    if (!updated || updated.pendingPassword || updated.password !== newPassword)
      throw new Error(
        "Password transition is unconfirmed; retain private ledger and do not replay.",
      );
    this.activeIdentity = updated;
    return updated;
  }

  async captureCheckout(
    action: () => Promise<unknown>,
    options: { identity?: Identity; holdFirstRequestMs?: number } = {},
  ): Promise<RecordedOrder> {
    if (this.rateLimit) throw this.rateLimit;
    if (this.checkoutListener) throw new Error("Only one checkout capture may run at a time.");
    this.captureIdentity = options.identity;
    this.capturePlacementStarted = false;
    this.checkoutHoldMs = options.holdFirstRequestMs ?? 0;
    if (this.checkoutHoldMs < 0 || this.checkoutHoldMs > 2_000)
      throw new Error("Invalid checkout observation window.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const captured = new Promise<RecordedOrder>((resolve, reject) => {
      this.checkoutListener = resolve;
      this.rejectCheckout = reject;
      timer = setTimeout(
        () =>
          reject(
            new Error(
              "Checkout response was not captured. Keep private ledger; never replay uncertain placement.",
            ),
          ),
        30_000,
      );
    });
    // Register a rejection handler before awaiting the UI action, which can fail independently.
    const completed = Promise.all([captured, action()]);
    try {
      return (await completed)[0];
    } finally {
      clearTimeout(timer);
      this.checkoutListener = undefined;
      this.rejectCheckout = undefined;
      this.captureIdentity = undefined;
      this.checkoutHoldMs = 0;
    }
  }

  cleanup(): Promise<void> {
    return cleanupLedger(this.ledger, this.baseURL, this.context.request);
  }

  async cleanupCart(): Promise<void> {
    if (this.activeIdentity || this.ledger.checkouts.some((entry) => entry.state === "pending"))
      return;
    const cart = object(await withCleanupRetry(() => this.api.json<unknown>("/store/cart")));
    const lines = cart["lines"];
    if (!Array.isArray(lines)) throw new Error("Cannot inspect the test's guest cart for cleanup.");
    if (lines.length === 0) return;
    const response = await withCleanupRetry(() =>
      this.api.fetch("/store/cart", { method: "DELETE" }),
    );
    if (response.status() !== 204)
      throw new Error(`Guest cart cleanup incomplete: HTTP ${String(response.status())}.`);
  }

  async settle(): Promise<void> {
    await Promise.all([...this.inFlight]);
  }

  private async guardedRoute(route: Route, retried = false): Promise<void> {
    try {
      await this.handle(route);
    } catch (error) {
      if (!retried && error instanceof BrowserTransportFailure && error.retryable) {
        // Re-enter all origin, protected-route, write and redirect guards for this one attempt.
        await this.guardedRoute(route, true);
        return;
      }
      const request = route.request();
      const imageTimeout =
        error instanceof Error &&
        error.message === "Image transport timed out; no retry was attempted.";
      this.routeFailures = [
        ...this.routeFailures,
        `Guarded request failed: ${requestSummary(request.method(), this.baseURL, request.url())}; inspect the private ledger for uncertain writes.${error instanceof BrowserTransportFailure ? `\nTransport failure class: ${error.classification}.` : ""}${imageTimeout ? "\nImage transport timed out; no retry was attempted." : ""}`,
      ];
      // A browser-closed/cancelled request is already unable to send; still preserve the original guard failure above.
      try {
        await route.abort("blockedbyclient");
      } catch {
        this.routeFailures = [
          ...this.routeFailures,
          `Failed route already closed: ${requestSummary(request.method(), this.baseURL, request.url())}`,
        ];
      }
    }
  }

  assertNoEgress(): void {
    if (this.violations.length || this.routeFailures.length) {
      throw new Error(
        `Smoke network guard failed: ${String(this.violations.length)} forbidden requests blocked; ${String(this.routeFailures.length)} guarded requests failed. No blocked request was forwarded.\n${[...this.violations, ...this.routeFailures, this.rateLimit?.message].filter(Boolean).join("\n")}`,
      );
    }
    if (this.rateLimit) throw this.rateLimit;
  }

  private async handle(route: Route): Promise<void> {
    if (this.rateLimit) {
      await route.abort("blockedbyclient");
      return;
    }
    const request = route.request();
    const summary = requestSummary(request.method(), this.baseURL, request.url());
    let url: URL;
    try {
      url = safeURL(this.baseURL, request.url());
    } catch {
      this.violations = [...this.violations, `Foreign or unsafe URL blocked: ${summary}`];
      await route.abort("blockedbyclient");
      return;
    }
    if (isPaymentPath(url.pathname)) {
      // The UI may automatically try to create an invoice on the order page. Stop it before any HTTP call.
      await route.abort("blockedbyclient");
      return;
    }
    if (isPrivatePath(url.pathname)) {
      this.violations = [...this.violations, `Admin or mailbox-token route blocked: ${summary}`];
      await route.abort("blockedbyclient");
      return;
    }
    const method = request.method();
    const isWrite = !["GET", "HEAD", "OPTIONS"].includes(method);
    let identity: Identity | undefined;
    let intent: CheckoutIntent | undefined;
    if (isWrite) {
      if (request.headers()["x-fluxkit-csrf"] !== "1")
        throw new Error("Browser write omitted the storefront CSRF header.");
      const data = request.postData() ? object(request.postDataJSON() as unknown) : {};
      if (!approvedWriteRoute(method, url.pathname, true))
        throw new Error("Smoke browser write outside approved scope.");
      approveOrderWrite(this.ledger, url.pathname, data);
      approveMaintenance(this.ledger, method, url.pathname, data);
      identity = approveAccountWrite(this.ledger, url.pathname, data);
      if (url.pathname === "/store/checkout/payment-methods") this.ledger.checkoutRequest();
      if (url.pathname === "/store/checkout") {
        if (!this.checkoutListener) throw new Error("Checkout requires an active durable capture.");
        if (this.capturePlacementStarted)
          throw new Error(
            "Second checkout blocked within the active capture; never replay placement.",
          );
        this.capturePlacementStarted = true;
        const owner = this.captureIdentity ?? this.activeIdentity;
        const contact =
          data["email"] === undefined && owner ? owner : approvedIdentity(this.ledger, data);
        approveContact(data, contact);
        approveCheckoutAddress(data, contact);
        if (
          data["firstName"] !== "QA" ||
          data["lastName"] !== "Smoke" ||
          data["phone"] !== contact.phone ||
          (data["paymentMethod"] !== undefined &&
            !["cod", "monobank", "liqpay", "wayforpay"].includes(String(data["paymentMethod"])))
        )
          throw new Error(
            "Smoke checkout requires synthetic contact and a known unpaid placement method.",
          );
        intent = this.ledger.beginCheckout(
          data,
          request.headers()["idempotency-key"] ?? "",
          owner?.id,
        );
      }
    }
    if (url.pathname.toLowerCase() === "/_next/image") {
      const source = url.searchParams.get("url");
      if (source) {
        try {
          const image = safeURL(this.baseURL, source);
          if (isPaymentPath(image.pathname) || isPrivatePath(image.pathname))
            throw new Error("Protected image source.");
        } catch {
          this.violations = [
            ...this.violations,
            `Unsafe image source blocked: ${summary}; source ${requestSummary("GET", this.baseURL, source)}`,
          ];
          await route.abort("blockedbyclient");
          return;
        }
      }
    }
    if (intent && this.checkoutHoldMs)
      await new Promise((resolve) => setTimeout(resolve, this.checkoutHoldMs));
    // No redirect is followed by the Node transport. Refuse browser redirects too: redirected requests can bypass routes.
    const response = await route
      .fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 })
      .catch((error: unknown) => {
        // Only a browser-confirmed cancellation plus a closed browser target is benign here.
        // A socket timeout remains a transport failure even when the browser later cancels.
        if (
          browserCancelledRead(route) &&
          error instanceof Error &&
          /^(?:route\.fetch: )?Target page, context or browser has been closed(?:[.!]|$)/.test(
            error.message,
          )
        )
          return undefined;
        throw new BrowserTransportFailure(
          error,
          method,
          url,
          request.resourceType() === "image",
          retryablePublicDocument(request, url),
        );
      });
    if (!response) return;
    if (response.status() >= 300 && response.status() < 400) {
      this.violations = [...this.violations, `Redirect blocked before browser follow: ${summary}`];
      await route.abort("blockedbyclient");
      return;
    }
    if (identity && url.pathname === "/store/account/register") {
      if (response.status() === 201) {
        this.ledger.accountState(identity.id, "registered");
        this.activeIdentity = identity;
      } else if (response.status() >= 400 && response.status() < 500 && response.status() !== 409)
        this.ledger.accountState(identity.id, "rejected");
    }
    if (identity && url.pathname === "/store/account/login" && response.status() === 200)
      this.activeIdentity = identity;
    if (url.pathname === "/store/account/logout" && response.status() === 204)
      this.activeIdentity = undefined;
    captureMaintenance(
      this.ledger,
      method,
      url.pathname,
      response.status(),
      url.pathname === "/store/account/addresses" && method === "POST" && response.status() === 201
        ? ((await response.json()) as unknown)
        : undefined,
    );
    if (intent) {
      if (response.status() === 200 || response.status() === 201) {
        const recorded = this.ledger.capture(intent, (await response.json()) as unknown);
        this.checkoutListener?.(recorded);
      } else if (response.status() >= 400 && response.status() < 500)
        this.ledger.checkoutState(intent.id, "rejected");
    }
    if (response.status() === 429) {
      this.rateLimit ??= rateLimitError(summary, response.headers()["retry-after"]);
      this.rejectCheckout?.(this.rateLimit);
      // Interrupt pending locator/navigation waits, retaining the context cookie jar for teardown.
      const reason = this.rateLimit.message;
      await Promise.all(this.context.pages().map((page) => page.close({ reason })));
      return;
    }
    try {
      await route.fulfill({ response });
    } catch (error) {
      // All request and redirect checks passed and transport completed. Read the browser's
      // cancellation before guardedRoute can issue its own blockedbyclient abort.
      if (!browserCancelledRead(route)) throw error;
    }
  }
}

export const test = base.extend<{ smoke: SmokeFixture; demoNoticeSeen: boolean }>({
  demoNoticeSeen: [true, { option: true }],
  smoke: [
    async ({ context, demoNoticeSeen, hasTouch }, use, testInfo) => {
      configureTouch(context, hasTouch);
      const config = runtime();
      const runId = testInfo.config.metadata["prodSmokeRunId"] as unknown;
      if (typeof runId !== "string")
        throw new Error("Use the dedicated e2e-prod/playwright.config.ts.");
      const smoke = new SmokeFixture(context, config, runId);
      // Do not repeatedly retry a prior test's ambiguous credentials or grow a run with unresolved writes.
      smoke.ledger.assertComplete();
      await smoke.install({ demoNoticeSeen });
      const failures: unknown[] = [];
      try {
        await use(smoke);
      } catch (error) {
        failures.push(error);
      }
      await smoke.settle();
      try {
        await smoke.cleanupCart();
      } catch (error) {
        failures.push(error);
      }
      try {
        await smoke.cleanup();
      } catch (error) {
        failures.push(error);
      }
      try {
        smoke.assertNoEgress();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length)
        throw new AggregateError(
          failures,
          failures
            .map((error) => (error instanceof Error ? error.message : "Smoke fixture failed"))
            .join("\n"),
        );
    },
    // Cleanup can honor a separate bounded Retry-After for each operation. Each HTTP call has its own deadline.
    { auto: true, timeout: 0 },
  ],
});
