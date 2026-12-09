import type { Diagnostics } from "./diagnostics.ts";
import { type APIRequestContext, type APIResponse } from "@playwright/test";
import { CSRF, isPaymentPath, isPrivatePath, requestSummary, safeURL } from "./runtime.ts";
import { Ledger, object, type Identity } from "./ledger.ts";
import { rateLimitError } from "./rate-limit.ts";
import { approveMaintenance, captureMaintenance } from "./account-guards.ts";
import {
  approveAccountWrite,
  approveContact,
  approvedWriteRoute,
  approveOrderWrite,
} from "./guards.ts";

export type RequestOptions = { method?: string; data?: unknown; headers?: Record<string, string> };

export class SafeStoreApi {
  private readonly context: APIRequestContext;
  readonly baseURL: string;
  private readonly ledger: Ledger;
  constructor(
    context: APIRequestContext,
    baseURL: string,
    ledger: Ledger,
    readonly diagnostics?: Diagnostics,
  ) {
    this.context = context;
    this.baseURL = baseURL;
    this.ledger = ledger;
  }

  get(path: string): Promise<APIResponse> {
    return this.fetch(path);
  }

  async fetch(path: string, options: RequestOptions = {}): Promise<APIResponse> {
    try {
      return await this.guardedFetch(path, options);
    } catch (error) {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "api request",
        error,
        method: options.method ?? "GET",
        url: path,
        guardRule: "storefront-scope",
      });
      throw error;
    }
  }

  private async guardedFetch(path: string, options: RequestOptions): Promise<APIResponse> {
    const method = (options.method ?? "GET").toUpperCase();
    const summary = requestSummary(method, this.baseURL, path);
    let url: URL;
    try {
      url = safeURL(this.baseURL, path);
    } catch {
      throw new Error(`Production smoke API refused an unsafe URL: ${summary}`);
    }
    const allowedWrite = approvedWriteRoute(method, url.pathname, false);
    if (
      !url.pathname.startsWith("/store/") ||
      isPaymentPath(url.pathname) ||
      isPrivatePath(url.pathname) ||
      !["GET", "POST", "PATCH", "DELETE"].includes(method) ||
      (method !== "GET" && !allowedWrite) ||
      Object.keys(options.headers ?? {}).some(
        (name) => !["accept", "x-fluxkit-csrf"].includes(name.toLowerCase()),
      )
    )
      throw new Error(
        `Production smoke API refused an endpoint, method or header outside its safety scope: ${summary}`,
      );
    if (method !== "GET") approveOrderWrite(this.ledger, url.pathname, options.data);
    if (method !== "GET") approveMaintenance(this.ledger, method, url.pathname, options.data);
    let identity: Identity | undefined;
    try {
      identity =
        method === "GET" ? undefined : approveAccountWrite(this.ledger, url.pathname, options.data);
      if (url.pathname === "/store/checkout/payment-methods" && method === "POST")
        this.ledger.checkoutRequest();
      if (url.pathname === "/store/account/me" && method !== "GET") {
        const data = object(options.data);
        if (
          !this.ledger.accounts.some((entry) => {
            try {
              approveContact(data, entry);
              return true;
            } catch {
              return false;
            }
          })
        )
          throw new Error("Contact is not synthetic.");
      }
    } catch (error) {
      this.diagnostics?.record({
        kind: "guard",
        step: "api request",
        error,
        method,
        url: path,
        guardRule: "storefront-scope",
      });
      throw new Error(`Smoke API write authorization or budget refused: ${summary}`, {
        cause: error,
      });
    }
    let response: APIResponse;
    try {
      response = await this.context.fetch(url.href, {
        method,
        ...(options.data === undefined ? {} : { data: options.data }),
        headers: { ...options.headers, ...(method === "GET" ? {} : CSRF) },
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 20_000,
      });
    } catch (error) {
      this.diagnostics?.record({
        kind: "request-failed",
        step: "api request",
        error,
        method,
        url: path,
        guardRule: "transport",
      });
      throw new Error(
        `Production smoke API transport failed: ${summary}; details withheld. Inspect the private ledger.`,
        { cause: error },
      );
    }
    if (response.status() >= 400)
      this.diagnostics?.record({
        kind: "request-failed",
        step: "api request",
        method,
        url: path,
        status: response.status(),
      });
    if (response.status() >= 300 && response.status() < 400) {
      this.diagnostics?.record({
        kind: "refused-request",
        step: "api request",
        method,
        url: path,
        status: response.status(),
        guardRule: "redirect",
      });
      throw new Error(`Production smoke API refused a redirect: ${summary}; no redirect followed.`);
    }
    if (url.pathname === "/store/account/register" && identity) {
      if (response.status() === 201) this.ledger.accountState(identity.id, "registered");
      else if (response.status() >= 400 && response.status() < 500 && response.status() !== 409)
        this.ledger.accountState(identity.id, "rejected");
    }
    captureMaintenance(
      this.ledger,
      method,
      url.pathname,
      response.status(),
      url.pathname === "/store/account/addresses" && method === "POST" && response.status() === 201
        ? ((await response.json()) as unknown)
        : undefined,
    );
    if (response.status() === 429) throw rateLimitError(summary, response.headers()["retry-after"]);
    return response;
  }

  async json<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.fetch(path, options);
    if (!response.ok())
      throw new Error(
        `Production smoke API answered HTTP ${String(response.status())}: ${requestSummary((options.method ?? "GET").toUpperCase(), this.baseURL, path)}; body withheld.`,
      );
    try {
      return (await response.json()) as T;
    } catch (error) {
      this.diagnostics?.record({
        kind: "failure",
        step: "api request",
        error,
        method: options.method ?? "GET",
        url: path,
        status: response.status(),
      });
      throw new Error(
        `Production smoke API returned invalid JSON: ${requestSummary((options.method ?? "GET").toUpperCase(), this.baseURL, path)}; body withheld.`,
        { cause: error },
      );
    }
  }
}
