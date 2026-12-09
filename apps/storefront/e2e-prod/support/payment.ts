import type { APIRequestContext, APIResponse, Page, Route } from "@playwright/test";
import { Ledger, object, type PaymentRecord, type RecordedOrder } from "./ledger.ts";
import { CSRF, safeURL } from "./runtime.ts";
import { rateLimitError, type RateLimitError } from "./rate-limit.ts";
import type { Diagnostics, GuardRule } from "./diagnostics.ts";

type PaymentFailureFacts = { status?: number; guardRule?: GuardRule; provider?: boolean };
const responseFailures = new WeakMap<object, PaymentFailureFacts>();
/** Carries response facts across the payment and general browser guard without changing Error objects. */
export function paymentResponseFailure(error: unknown): PaymentFailureFacts | undefined {
  return typeof error === "object" && error !== null ? responseFailures.get(error) : undefined;
}
function rememberFailure(error: unknown, facts: PaymentFailureFacts): object {
  const failure =
    typeof error === "object" && error !== null
      ? error
      : new Error("Payment request failed; retain private ledger and never replay.");
  responseFailures.set(failure, facts);
  return failure;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statuses = ["waiting", "processing", "paid", "failed", "expired"] as const;
export { operatorInstruction as PAYMENT_OPERATOR_INSTRUCTION } from "./privacy-policy.ts";

/** Mirrors monobank/src/invoice.ts. No wildcard, userinfo, explicit port or encoded/control spelling. */
export function verifiedMonobankURL(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 2048 || /[\s\\%]/.test(raw))
    throw new Error("Payment provider navigation refused.");
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    !["pay.mbnk.biz", "pay.monobank.ua"].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !/^https:\/\/(?:pay\.mbnk\.biz|pay\.monobank\.ua)\//.test(raw)
  )
    throw new Error("Payment provider navigation refused.");
  return url.href;
}

export class PaymentHarness {
  private destination: string | undefined;
  private providerPage: Page | undefined;
  private providerEntered = false;
  private rateLimit: RateLimitError | undefined;
  constructor(
    private readonly ledger: Ledger,
    private readonly baseURL: string,
    private readonly context: APIRequestContext,
    readonly mode: PaymentRecord["mode"],
    private readonly ownerPage?: Page,
    private readonly onRateLimit?: (error: RateLimitError) => Promise<void>,
    private readonly diagnostics?: Diagnostics,
  ) {}

  /** Operator mode only, once the human is on the provider's page: that page's other-origin traffic. */
  allowsProviderThirdParty(page: Page): boolean {
    return this.mode === "human" && this.providerEntered && page === this.providerPage;
  }

  /** Operator mode only: the provider page's own WebSockets (the storefront never opens one). */
  allowsProviderSocket(rawURL: string): boolean {
    let origin: string;
    try {
      origin = new URL(rawURL.replace(/^ws/, "http")).origin;
    } catch {
      return false;
    }
    return this.mode === "human" && this.providerEntered && origin !== this.baseURL;
  }

  get record(): PaymentRecord {
    const record = this.ledger.payments[0];
    if (!record) throw new Error("Payment outcome has not been captured; never replay creation.");
    return record;
  }

  private ownOrder(value: unknown): RecordedOrder {
    const data = object(value);
    const order = this.ledger.orders.find(
      (entry) =>
        entry.access === "guest" &&
        entry.number === data["number"] &&
        entry.accessToken === data["accessToken"],
    );
    if (!order || order.access !== "guest")
      throw new Error("Payment access requires the captured run guest order.");
    return order;
  }

  private authorize(
    path: string,
    method: string,
    value: unknown,
    key?: string,
    step: "api request" | "browser request" = "api request",
  ): void {
    try {
      this.authorizeRequest(path, method, value, key);
    } catch (error) {
      this.diagnostics?.record({
        kind: "guard",
        step,
        method,
        url: path,
        error,
        guardRule: "payment-capability",
      });
      throw rememberFailure(error, {
        guardRule: error === this.rateLimit ? "rate-limit" : "payment-capability",
      });
    }
  }

  private authorizeRequest(path: string, method: string, value: unknown, key?: string): void {
    if (this.rateLimit) throw rememberFailure(this.rateLimit, { guardRule: "rate-limit" });
    if (method !== "POST") throw new Error("Payment method refused.");
    const data = object(value);
    const order = this.ownOrder(data);
    if (path === "/store/orders/payments") {
      if (
        Object.keys(data).some(
          (field) => !["number", "accessToken", "provider", "locale"].includes(field),
        ) ||
        (data["provider"] !== undefined && data["provider"] !== "monobank") ||
        !["en", "uk"].includes(String(data["locale"])) ||
        !uuid.test(key ?? "")
      )
        throw new Error("Only the captured Monobank choice without a client amount is authorized.");
      this.ledger.beginPayment(order.id, this.mode, key ?? "");
      return;
    }
    if (
      path !== "/store/orders/payments/status" ||
      Object.keys(data).some((field) => !["number", "accessToken", "paymentId"].includes(field)) ||
      this.record.orderId !== order.id ||
      data["paymentId"] !== this.record.paymentId ||
      !uuid.test(String(data["paymentId"])) ||
      this.record.statusReads >= 50
    )
      throw new Error(
        "Payment status requires the exact run-owned attempt and a bounded read budget.",
      );
    this.ledger.updatePayment({ statusReads: this.record.statusReads + 1 });
  }

  private capture(path: string, value: unknown): void {
    const answer = object(value);
    const paymentId = answer["paymentId"];
    const state = answer["status"];
    const expiresAt = answer["expiresAt"];
    if (
      typeof paymentId !== "string" ||
      !uuid.test(paymentId) ||
      !statuses.includes(state as (typeof statuses)[number]) ||
      typeof expiresAt !== "string" ||
      !Number.isFinite(Date.parse(expiresAt)) ||
      (this.record.paymentId !== undefined && this.record.paymentId !== paymentId)
    )
      throw new Error("Malformed payment answer; retain private ledger and never replay.");
    const redirectUrl =
      path === "/store/orders/payments" && state === "waiting"
        ? verifiedMonobankURL(answer["redirectUrl"])
        : this.destination;
    this.destination = redirectUrl;
    this.ledger.updatePayment({
      paymentId,
      state: state as PaymentRecord["state"],
      expiresAt,
      ...(redirectUrl ? { redirectHost: new URL(redirectUrl).hostname } : {}),
    });
    if (state === "paid" && path.endsWith("/status")) {
      if (path.endsWith("/status") && answer["orderStatus"] !== "paid")
        throw new Error("Paid attempt did not confirm the paid order.");
      this.ledger.paid(this.record.orderId);
    }
  }

  private async inspectResponse(
    path: string,
    response: APIResponse,
    step: "api request" | "browser request" = "api request",
  ): Promise<void> {
    const status = response.status();
    try {
      if (status === 429) await this.stopOnRateLimit("POST [payment endpoint]", response);
      if (status >= 300 && status < 400) throw new Error("Payment redirect refused before follow.");
      if (status !== 200 && status !== 201)
        throw new Error("Payment request failed; retain private ledger and never replay.");
      this.capture(path, (await response.json()) as unknown);
    } catch (error) {
      this.diagnostics?.record({
        kind: "failure",
        step,
        method: "POST",
        url: path,
        status,
        error,
        guardRule: status >= 300 && status < 400 ? "redirect" : undefined,
      });
      throw rememberFailure(error, {
        status,
        guardRule:
          status >= 300 && status < 400 ? "redirect" : status === 429 ? "rate-limit" : undefined,
      });
    }
  }

  async browserStore(route: Route, url: URL): Promise<boolean> {
    return this.observe("browser request", route.request().method(), url.pathname, () =>
      this.browserStoreRequest(route, url),
    );
  }

  private async browserStoreRequest(route: Route, url: URL): Promise<boolean> {
    if (this.rateLimit) throw rememberFailure(this.rateLimit, { guardRule: "rate-limit" });
    if (this.ownerPage && route.request().frame().page() !== this.ownerPage)
      throw new Error("Payment request is outside the placing page.");
    if (url.pathname === "/en/payment/return" || url.pathname === "/uk/payment/return") {
      if (
        route.request().method() !== "GET" ||
        url.searchParams.get("payment") !== this.record.paymentId ||
        [...url.searchParams.keys()].some((field) => field !== "payment")
      )
        throw new Error("Only the exact own-attempt return document is authorized.");
      return false;
    }
    const request = route.request();
    if (url.search || request.headers()["x-fluxkit-csrf"] !== "1")
      throw new Error("Payment request boundary refused.");
    this.authorize(
      url.pathname,
      request.method(),
      request.postDataJSON() as unknown,
      request.headers()["idempotency-key"],
      "browser request",
    );
    let response: APIResponse;
    try {
      response = await this.fetchResponse(() =>
        route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 20_000 }),
      );
      await this.inspectResponse(url.pathname, response, "browser request");
    } catch (error) {
      if (url.pathname === "/store/orders/payments")
        this.ledger.updatePayment({ state: "uncertain", residual: "operator_review_required" });
      throw error;
    }
    await this.observeResponse(response, () => route.fulfill({ response }));
    return true;
  }

  async status(order: RecordedOrder): Promise<Record<string, unknown>> {
    return this.observe("api request", "POST", "/store/orders/payments/status", () =>
      this.statusRequest(order),
    );
  }

  private async statusRequest(order: RecordedOrder): Promise<Record<string, unknown>> {
    if (order.access !== "guest") throw new Error("Expected guest payment access.");
    const data = {
      number: order.number,
      accessToken: order.accessToken,
      paymentId: this.record.paymentId,
    };
    this.authorize("/store/orders/payments/status", "POST", data);
    const response = await this.fetchResponse(() =>
      this.context.fetch(`${this.baseURL}/store/orders/payments/status`, {
        method: "POST",
        data,
        headers: CSRF,
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 20_000,
      }),
    );
    return this.observeResponse(response, async () => {
      await this.inspectResponse("/store/orders/payments/status", response);
      return object((await response.json()) as unknown);
    });
  }

  async unsignedWebhook(): Promise<void> {
    return this.observe("api request", "POST", "/webhooks/payments/monobank", () =>
      this.unsignedWebhookRequest(),
    );
  }

  private async unsignedWebhookRequest(): Promise<void> {
    if (this.rateLimit) throw rememberFailure(this.rateLimit, { guardRule: "rate-limit" });
    if (!this.record.paymentId || this.record.unsignedSent)
      throw new Error("Unsigned webhook budget refused.");
    this.ledger.updatePayment({ unsignedSent: true });
    const response = await this.fetchResponse(() =>
      this.context.fetch(`${this.baseURL}/webhooks/payments/monobank`, {
        method: "POST",
        data: { reference: this.record.paymentId, status: "created" },
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 20_000,
      }),
    );
    await this.observeResponse(response, async () => {
      if (response.status() !== 401)
        this.diagnostics?.record({
          kind: "failure",
          step: "api request",
          method: "POST",
          url: "/webhooks/payments/monobank",
          status: response.status(),
          error: new Error("Unsigned webhook did not return the documented empty 401."),
        });
      if (response.status() === 401)
        this.diagnostics?.record({
          kind: "http-response",
          step: "api request",
          method: "POST",
          url: "/webhooks/payments/monobank",
          status: 401,
          error: new Error("Expected unsigned webhook authentication refusal."),
        });
      if (response.status() === 429)
        await this.stopOnRateLimit("POST [unsigned webhook]", response);
      if (response.status() !== 401 || (await response.body()).length !== 0)
        throw new Error("Unsigned webhook did not return the documented empty 401.");
    });
  }

  /** Called before the general request inspector: provider fields/bodies/headers are never read. */
  async external(route: Route): Promise<boolean> {
    // Never pass a signed provider URL, query, request body or header into diagnostics.
    return this.observe(
      "browser request",
      route.request().method(),
      "/{payment-provider}",
      () => this.externalRequest(route),
      "payment-capability",
    );
  }

  private async externalRequest(route: Route): Promise<boolean> {
    if (this.rateLimit) {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "browser request",
        method: route.request().method(),
        url: "/{payment-provider}",
        error: this.rateLimit,
        guardRule: "rate-limit",
      });
      await route.abort("blockedbyclient");
      return true;
    }
    const request = route.request();
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return false;
    }
    if (url.origin === this.baseURL) {
      if (this.providerEntered) {
        const isReturn =
          request.isNavigationRequest() &&
          request.frame().page() === this.providerPage &&
          request.frame() === this.providerPage.mainFrame() &&
          request.method() === "GET" &&
          /^\/(?:en|uk)\/payment\/return$/.test(url.pathname) &&
          url.search === `?payment=${this.record.paymentId ?? ""}`;
        if (!isReturn) throw new Error("Provider cannot invoke storefront authority.");
        this.providerEntered = false;
      }
      return false;
    }
    const payment = this.ledger.payments[0];
    if (!payment || !this.destination) return false;
    const provider = new URL(verifiedMonobankURL(this.destination));
    if (url.origin !== provider.origin) {
      // Mode and entry first: before the human is on the provider page nothing else is consulted.
      if (!this.providerEntered || !this.allowsProviderThirdParty(request.frame().page()))
        throw new Error("Payment foreign origin blocked.");
      // Seen live: the provider's page loads assets and services from other origins and cannot be
      // completed without them. The human drives that page; the suite passes those requests through
      // untouched and never reads them. Storefront-origin requests stay guarded above.
      await route.continue();
      return true;
    }
    const frame = request.frame();
    if (frame !== frame.page().mainFrame() && this.allowsProviderThirdParty(frame.page())) {
      // The provider page's own frames (for example card verification) while the human completes it.
      await route.continue();
      return true;
    }
    if (
      frame !== frame.page().mainFrame() ||
      (this.ownerPage && frame.page() !== this.ownerPage) ||
      (this.providerPage && this.providerPage !== frame.page())
    )
      throw new Error("Provider popup, frame or worker blocked.");
    if (
      !this.providerEntered &&
      (!request.isNavigationRequest() ||
        request.url() !== provider.href ||
        request.method() !== "GET")
    )
      throw new Error("Provider entry must be the exact captured invoice navigation.");
    if (request.isNavigationRequest()) {
      if (
        frame !== frame.page().mainFrame() ||
        (this.mode === "automatic" && request.url() !== provider.href)
      )
        throw new Error("Payment navigation is not the captured main-frame destination.");
      this.providerPage = frame.page();
      if (this.mode === "automatic") {
        if (request.method() !== "GET" || payment.navigationAborts >= 2)
          throw new Error("Payment navigation method or two-navigation budget refused.");
        this.ledger.updatePayment({ navigationAborts: payment.navigationAborts + 1 });
        this.diagnostics?.record({
          kind: "refused-request",
          step: "browser request",
          method: request.method(),
          url: "/{payment-provider}",
          guardRule: "payment-capability",
          error: new Error("Expected automatic provider navigation blocked before transport."),
        });
        await route.abort("blockedbyclient");
        return true;
      }
    }
    if (this.mode !== "human" || !["GET", "HEAD", "POST"].includes(request.method()))
      throw new Error("Provider request refused.");
    this.providerEntered = true;
    // Native routed request transport, once only. No postData*, headers, response body or card DOM inspection.
    const response = await this.fetchResponse(() =>
      route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 }),
    );
    return this.observeResponse(response, async () => {
      if (response.status() >= 400)
        this.diagnostics?.record({
          kind: "failure",
          step: "browser request",
          method: request.method(),
          url: "/{payment-provider}",
          status: response.status(),
          error: new Error("Payment provider response requires review; details withheld."),
        });
      if (response.status() === 429)
        await this.stopOnRateLimit("GET [provider endpoint]", response);
      if (response.status() >= 300 && response.status() < 400) {
        const location = response.headers()["location"];
        const destination = safeURL(this.baseURL, location ?? "");
        if (
          ![302, 303].includes(response.status()) ||
          !request.isNavigationRequest() ||
          !/^\/(?:en|uk)\/payment\/return$/.test(destination.pathname) ||
          destination.search !== `?payment=${payment.paymentId ?? ""}`
        ) {
          this.diagnostics?.record({
            kind: "refused-request",
            step: "browser request",
            method: request.method(),
            url: "/{payment-provider}",
            status: response.status(),
            guardRule: "redirect",
            error: new Error("Provider redirect blocked; no body replay or unguarded follow."),
          });
          throw new Error("Provider redirect blocked; no body replay or unguarded follow.");
        }
        // A local document initiates a fresh guarded GET; no 3xx reaches Chromium or WebKit.
        await route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<script>location.replace(${JSON.stringify(destination.href).replaceAll("<", "\\u003c")})</script>`,
        });
        return true;
      }
      await route.fulfill({ response });
      return true;
    });
  }

  private async fetchResponse(fetch: () => Promise<APIResponse>): Promise<APIResponse> {
    try {
      return await fetch();
    } catch (error) {
      throw rememberFailure(error, { guardRule: "transport" });
    }
  }

  private async observeResponse<T>(response: APIResponse, run: () => Promise<T>): Promise<T> {
    const status = response.status();
    try {
      return await run();
    } catch (error) {
      throw rememberFailure(error, {
        status,
        guardRule:
          status >= 300 && status < 400 ? "redirect" : status === 429 ? "rate-limit" : undefined,
      });
    }
  }

  private async observe<T>(
    step: "api request" | "browser request",
    method: string,
    url: string,
    run: () => Promise<T>,
    guardRule?: GuardRule,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const response = paymentResponseFailure(error);
      const failure =
        url === "/{payment-provider}"
          ? rememberFailure(error, {
              ...response,
              guardRule: response ? response.guardRule : guardRule,
              provider: true,
            })
          : error;
      this.diagnostics?.record({
        kind:
          response?.guardRule === "redirect"
            ? "refused-request"
            : response?.guardRule === "transport"
              ? "request-failed"
              : "failure",
        step,
        method,
        url,
        error: failure,
        status: response?.status,
        guardRule: response ? response.guardRule : guardRule,
      });
      throw failure;
    }
  }

  private async stopOnRateLimit(summary: string, response: APIResponse): Promise<never> {
    this.rateLimit ??= rateLimitError(summary, response.headers()["retry-after"]);
    await this.onRateLimit?.(this.rateLimit);
    throw this.rateLimit;
  }
}
