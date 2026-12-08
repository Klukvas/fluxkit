import { isBrowserCancelledRead } from "./admin-policy.ts";
import { RETRYABLE_TRANSPORT, transportClass, type TransportClass } from "./transport-class.ts";
import { privateAdminFailure } from "./admin-state.ts";
import { Diagnostics, diagnosticsFor } from "./diagnostics.ts";
import {
  test as base,
  expect,
  type BrowserContext,
  type Request,
  type Route,
  type TestInfo,
} from "@playwright/test";
import { approveMaintenance, captureMaintenance } from "./account-guards.ts";
import { SafeStoreApi } from "./api.ts";
import { PaymentHarness, paymentResponseFailure } from "./payment.ts";
import {
  assertTestPaymentOrigin,
  sanitizeSensitiveErrors,
  sensitiveFailure,
  sensitiveProject,
} from "./privacy-policy.ts";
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
      RETRYABLE_TRANSPORT.includes(classification);
  }
}

function browserCancelledRead(route: Route): boolean {
  const request = route.request();
  return isBrowserCancelledRead(request.method(), request.failure()?.errorText);
}

export class SmokeFixture {
  readonly api: SafeStoreApi;
  readonly ledger: Ledger;
  readonly baseURL: string;
  private readonly config: Runtime;
  private readonly context: BrowserContext;
  private payment: PaymentHarness | undefined;
  private activeIdentity: Identity | undefined;
  private captureIdentity: Identity | undefined;
  private checkoutListener: ((order: RecordedOrder) => void) | undefined;
  private rejectCheckout: ((error: Error) => void) | undefined;
  private rateLimit: Error | undefined;
  private checkoutHoldMs = 0;
  private capturePlacementStarted = false;
  private requiredPaymentMethod: "cod" | "monobank" | undefined;
  private violations: string[] = [];
  private routeFailures: string[] = [];
  private inFlight = new Set<Promise<void>>();

  constructor(
    context: BrowserContext,
    config: Runtime,
    runId: string,
    readonly diagnostics?: Diagnostics,
  ) {
    this.context = context;
    this.config = config;
    this.baseURL = config.baseURL;
    this.ledger = new Ledger(config, undefined, runId);
    this.api = new SafeStoreApi(context.request, config.baseURL, this.ledger, diagnostics);
  }

  identity(label: string): Identity {
    return this.ledger.identity(label, this.config.emailTemplate);
  }

  guestIdentity(label: string): Identity {
    return this.ledger.guestIdentity(label, this.config.emailTemplate);
  }

  get paymentEnabled(): boolean {
    return this.payment !== undefined;
  }

  enablePayment(mode: "automatic" | "human"): PaymentHarness {
    assertTestPaymentOrigin(mode === "human" ? "payment-operator" : "payment", this.baseURL);
    if (this.config.emailTemplate !== "qa+{tag}@example.com")
      throw new Error("Payment writes require the exact operator-attested TEST deployment.");
    if (
      this.payment ||
      this.ledger.checkouts.length ||
      this.ledger.payments.length ||
      this.context.pages().length !== 1
    )
      throw new Error("Payment capability requires a fresh batch.");
    this.payment = new PaymentHarness(
      this.ledger,
      this.baseURL,
      this.context.request,
      mode,
      this.context.pages()[0],
      async (error) => {
        this.rateLimit ??= error;
        this.rejectCheckout?.(this.rateLimit);
        await Promise.all(
          this.context.pages().map((page) => page.close({ reason: error.message })),
        );
      },
      this.diagnostics,
    );
    return this.payment;
  }

  async install({ demoNoticeSeen = true }: { demoNoticeSeen?: boolean } = {}): Promise<void> {
    this.diagnostics?.observeContext(this.context, this.baseURL);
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
      if (this.payment?.allowsProviderSocket(socket.url())) {
        socket.connectToServer();
        return;
      }
      this.diagnostics?.record({
        kind: "refused-request",
        step: "websocket",
        method: "GET",
        url: socket.url(),
        guardRule: "websocket",
      });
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
    options: {
      identity?: Identity;
      holdFirstRequestMs?: number;
      requiredPaymentMethod?: "cod" | "monobank";
    } = {},
  ): Promise<RecordedOrder> {
    if (this.rateLimit) throw this.rateLimit;
    if (this.checkoutListener) throw new Error("Only one checkout capture may run at a time.");
    this.captureIdentity = options.identity;
    this.requiredPaymentMethod = options.requiredPaymentMethod;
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
      this.requiredPaymentMethod = undefined;
      this.checkoutHoldMs = 0;
    }
  }

  cleanup(): Promise<void> {
    return cleanupLedger(this.ledger, this.baseURL, this.context.request, this.diagnostics);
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
    const observed: { status?: number } = {};
    try {
      await this.handle(route, observed);
    } catch (error) {
      const request = route.request();
      const payment = paymentResponseFailure(error);
      const status = observed.status ?? payment?.status;
      this.diagnostics?.record({
        kind:
          error instanceof BrowserTransportFailure || payment?.guardRule === "transport"
            ? "request-failed"
            : status !== undefined
              ? "failure"
              : "guard",
        step: "browser request",
        error,
        method: request.method(),
        url: payment?.provider ? "/{payment-provider}" : request.url(),
        status,
        guardRule:
          error instanceof BrowserTransportFailure
            ? "transport"
            : payment
              ? payment.guardRule
              : status === undefined
                ? "storefront-scope"
                : undefined,
      });
      if (!retried && error instanceof BrowserTransportFailure && error.retryable) {
        // Re-enter all origin, protected-route, write and redirect guards for this one attempt.
        await this.guardedRoute(route, true);
        return;
      }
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

  private async handle(route: Route, observed: { status?: number }): Promise<void> {
    if (this.rateLimit) {
      await route.abort("blockedbyclient");
      return;
    }
    if (this.payment && (await this.payment.external(route))) return;
    const request = route.request();
    const summary = requestSummary(request.method(), this.baseURL, request.url());
    let url: URL;
    try {
      url = safeURL(this.baseURL, request.url());
    } catch {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "browser request",
        method: request.method(),
        url: request.url(),
        guardRule: "origin",
      });
      this.violations = [...this.violations, `Foreign or unsafe URL blocked: ${summary}`];
      await route.abort("blockedbyclient");
      return;
    }
    if (isPaymentPath(url.pathname) && this.payment) {
      if (await this.payment.browserStore(route, url)) return;
    } else if (isPaymentPath(url.pathname)) {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "browser request",
        method: request.method(),
        url: request.url(),
        guardRule: "payment-capability",
      });
      // The UI may automatically try to create an invoice on the order page. Stop it before any HTTP call.
      await route.abort("blockedbyclient");
      return;
    }
    if (isPrivatePath(url.pathname)) {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "browser request",
        method: request.method(),
        url: request.url(),
        guardRule: "protected-route",
      });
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
        if (this.requiredPaymentMethod && data["paymentMethod"] !== this.requiredPaymentMethod)
          throw new Error(
            "Checkout payment method differs from the specialized project; no order sent.",
          );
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
        } catch (error) {
          this.diagnostics?.record({
            kind: "refused-request",
            step: "browser request",
            error,
            method,
            url: request.url(),
            guardRule: "image-source",
          });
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
    observed.status = response.status();
    if (response.status() >= 400)
      this.diagnostics?.record({
        kind: "request-failed",
        step: "browser request",
        method,
        url: request.url(),
        status: response.status(),
      });
    if (response.status() >= 300 && response.status() < 400) {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "browser request",
        method,
        url: request.url(),
        status: response.status(),
        guardRule: "redirect",
      });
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

/** Playwright may record body errors without rejecting use(); sanitize independently of cleanup failures. */
export async function runSmokeFixture(
  smoke: Pick<
    SmokeFixture,
    "paymentEnabled" | "settle" | "cleanupCart" | "cleanup" | "assertNoEgress"
  > & { diagnostics?: Diagnostics },
  use: () => Promise<unknown>,
  testInfo: Pick<TestInfo, "errors" | "project">,
): Promise<void> {
  const failures: unknown[] = [];
  for (const action of [
    use,
    () => smoke.settle(),
    () => smoke.cleanupCart(),
    () => smoke.cleanup(),
    () => smoke.assertNoEgress(),
  ]) {
    try {
      await action();
    } catch (error) {
      smoke.diagnostics?.record({
        kind: "failure",
        step: action === use ? "scenario" : "fixture teardown",
        error,
      });
      failures.push(error);
    }
  }
  if ("annotations" in testInfo) smoke.diagnostics?.captureTestInfo(testInfo as TestInfo);
  if (smoke.paymentEnabled || sensitiveProject(testInfo.project.name)) {
    sanitizeSensitiveErrors(testInfo);
    if (failures.length) throw new Error(sensitiveFailure);
    return;
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(
      failures,
      failures
        .map((error) => (error instanceof Error ? error.message : "Smoke fixture failed"))
        .join("\n"),
    );
}

export const test = base.extend<{ smoke: SmokeFixture; demoNoticeSeen: boolean }>({
  demoNoticeSeen: [true, { option: true }],
  smoke: [
    async ({ context, demoNoticeSeen, hasTouch }, use, testInfo) => {
      const diagnostics = diagnosticsFor(testInfo);
      let scenarioStarted = false;
      try {
        diagnostics?.observeContext(context, runtime().baseURL);
        configureTouch(context, hasTouch);
        const config = runtime();
        const runId = testInfo.config.metadata["prodSmokeRunId"] as unknown;
        if (typeof runId !== "string")
          throw new Error("Use the dedicated e2e-prod/playwright.config.ts.");
        const smoke = new SmokeFixture(context, config, runId, diagnostics);
        // Do not repeatedly retry a prior test's ambiguous credentials or grow a run with unresolved writes.
        smoke.ledger.assertComplete();
        await smoke.install({ demoNoticeSeen });
        scenarioStarted = true;
        await runSmokeFixture(smoke, () => use(smoke), testInfo);
      } catch (error) {
        diagnostics?.record({
          kind: "failure",
          step: scenarioStarted ? "fixture teardown" : "fixture setup",
          error,
        });
        if (sensitiveProject(testInfo.project.name) && testInfo.expectedStatus !== "skipped") {
          sanitizeSensitiveErrors(testInfo);
          throw privateAdminFailure();
        }
        throw error;
      }
    },
    // Cleanup can honor a separate bounded Retry-After for each operation. Each HTTP call has its own deadline.
    { auto: true, timeout: 0 },
  ],
});
