import { ADMIN_OPERATIONS } from "@fluxkit/api-client";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { BrowserContext, TestInfo } from "@playwright/test";
import type { TestError } from "@playwright/test/reporter";
import { privateAdminPath, savePrivateJson } from "./admin-state.ts";
import { sensitiveProject } from "./privacy-policy.ts";
import { requestSummary, resultsRoot } from "./runtime.ts";

export { approvedReasons, safeFailureSummary } from "./diagnostics-policy.ts";
import { approvedReasons, safeFailureSummary } from "./diagnostics-policy.ts";

export type DiagnosticKind =
  | "http-response"
  | "failure"
  | "guard"
  | "refused-request"
  | "console"
  | "request-failed"
  | "precondition";
export type DiagnosticStep =
  | "fixture setup"
  | "scenario"
  | "fixture teardown"
  | "browser request"
  | "api request"
  | "console"
  | "page error"
  | "precondition"
  | "runner"
  | "websocket"
  | "test step";
export type GuardRule =
  | "origin"
  | "protected-route"
  | "payment-capability"
  | "image-source"
  | "redirect"
  | "storefront-scope"
  | "admin-scope"
  | "transport"
  | "websocket"
  | "rate-limit";
export type DiagnosticInput = {
  kind: DiagnosticKind;
  step: DiagnosticStep;
  error?: unknown;
  method?: string;
  url?: string;
  status?: number;
  guardRule?: GuardRule;
};

/** An arbitrary free-text console line can contain names and addresses even after token scrubbing. */
export function safeConsoleMessage(raw: string): string {
  const fragments = [
    ...stripVTControlCharacters(raw)
      .slice(0, 300)
      .matchAll(
        /(?:TypeError|ReferenceError|SyntaxError|RangeError|NetworkError):?|Failed to fetch|Failed to load resource|NetworkError when attempting to fetch resource|Cannot read properties of (?:undefined|null)|[Hh]ydration (?:failed|error|mismatch)|(?:net::)?ERR_(?:ABORTED|CONNECTION_RESET|CONNECTION_REFUSED|NETWORK_CHANGED|FAILED)|status of [1-5]\d{2}\b/g,
      ),
  ].map((match) => match[0]);
  return fragments.length
    ? `${fragments.join(" … ")} [withheld]`.slice(0, 300)
    : "Browser console error; free text withheld.";
}

export function diagnosticRoute(method: string, raw: string): { method: string; route: string } {
  if (raw === "/{payment-provider}")
    return {
      method: requestSummary(method, "https://smoke.invalid", "/").split(" ")[0] ?? "OTHER",
      route: "/{payment-provider}",
    };
  const [verb, , path] = requestSummary(method, "https://smoke.invalid", raw).split(" ");
  let route = path?.replaceAll("[redacted]", "{redacted}") ?? "/{redacted}";
  if (
    path === "/webhooks/[redacted]" &&
    /^https?:\/\/[^/]+\/webhooks\/payments\/monobank(?:\?|$)/.test(raw)
  )
    route = "/webhooks/payments/monobank";
  // Match complete known administrative structures; every identifier remains a placeholder.
  const pathname = (() => {
    try {
      return new URL(raw, "https://smoke.invalid").pathname;
    } catch {
      return "";
    }
  })();
  const operation = Object.values(ADMIN_OPERATIONS).find(
    (operation) =>
      (operation.method === verb || verb === "OTHER") &&
      new RegExp(`^${operation.path.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(pathname),
  );
  if (pathname === "/webhooks/payments/monobank") route = pathname;
  if (operation) route = operation.path.replace(/\{[^}]+\}/g, ":id");
  else if (
    /^\/admin-ui(?:\/|\/(?:account|products|orders|payments|customers|shipping|email|integrations|settings|privacy|audit|users|help|catalog\/(?:attributes|options|product-types|brands|categories|search)|storefront\/banners))?$/.test(
      pathname,
    )
  )
    route = pathname;
  else if (/^\/admin-ui\/(orders|products)\/[^/]+$/.test(pathname))
    route = `/admin-ui/${pathname.split("/")[2] ?? "redacted"}/:id`;
  route = route.replaceAll("{redacted}", ":id");
  return { method: verb ?? "OTHER", route };
}

function errorFacts(value: unknown): { errorClass: string; message: string } {
  const error = value instanceof Error ? value : undefined;
  const classes = new Set([
    "Error",
    "TypeError",
    "RangeError",
    "SyntaxError",
    "TimeoutError",
    "AggregateError",
    "CleanupFailure",
    "RateLimitError",
    "BrowserTransportFailure",
    "AdminUnavailable",
  ]);
  const leading = (error?.message.split("\n")[0] ?? "").replace(
    /^(?:route|apiRequestContext)\.\w+: /,
    "",
  );
  const rawClass =
    /^(?:(?:read|write|connect) )?(ECONNRESET|EPIPE|ECONNREFUSED)\b/.exec(leading)?.[1] ??
    (/^socket hang up(?:\s|$)/.test(leading) ? "SOCKET_HANG_UP" : undefined) ??
    (/^(?:Timeout|ETIMEDOUT)\b|Timeout \d+ms exceeded/.test(leading) ? "TIMEOUT" : undefined);
  const classification = error && "classification" in error ? error.classification : undefined;
  const transport =
    typeof classification === "string" &&
    /^(?:ECONNRESET|EPIPE|SOCKET_HANG_UP|ECONNREFUSED|TIMEOUT|RESPONSE_BODY|CANCELLED|OTHER)$/.test(
      classification,
    )
      ? classification
      : undefined;
  const testError = typeof value === "object" && value !== null ? (value as TestError) : {};
  return {
    errorClass:
      transport ??
      rawClass ??
      (error && classes.has(error.constructor.name)
        ? error.constructor.name
        : error && classes.has(error.name)
          ? error.name
          : "Error"),
    message:
      rawClass || transport
        ? `Transport failure: ${transport ?? rawClass}.`
        : safeFailureSummary({
            message: error?.message ?? testError.message,
            value: testError.value,
          }),
  };
}

export class Diagnostics {
  private readonly observedContexts = new WeakSet<BrowserContext>();
  readonly path: string;
  constructor(
    readonly runId: string,
    readonly testTitle: string,
  ) {
    if (!/^[a-z0-9-]{5,80}$/.test(runId)) throw new Error("Invalid smoke diagnostics run id.");
    this.path = privateAdminPath(
      resolve(resultsRoot, "private", `diagnostics-${runId}.json`),
      false,
    );
    if (lstatSync(this.path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("Smoke diagnostics refuse symlinks.");
    if (!existsSync(this.path))
      savePrivateJson(this.path, { schemaVersion: 1, runId, entries: [] });
  }
  private append(entry: object): void {
    privateAdminPath(this.path, false);
    if (lstatSync(this.path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("Smoke diagnostics refuse symlinks.");
    const previous: unknown = existsSync(this.path)
      ? JSON.parse(readFileSync(this.path, "utf8"))
      : { schemaVersion: 1, runId: this.runId, entries: [] };
    if (
      typeof previous !== "object" ||
      previous === null ||
      !("schemaVersion" in previous) ||
      previous.schemaVersion !== 1 ||
      !("runId" in previous) ||
      previous.runId !== this.runId ||
      !("entries" in previous) ||
      !Array.isArray(previous.entries)
    )
      throw new Error("Invalid private smoke diagnostics file.");
    // The production config enforces one worker. Synchronous read/replace also preserves prior worker evidence.
    savePrivateJson(this.path, {
      schemaVersion: 1,
      runId: this.runId,
      entries: [...previous.entries, entry],
    });
  }
  record(input: DiagnosticInput): void {
    const facts = errorFacts(input.error);
    this.append({
      testTitle: this.testTitle,
      kind: input.kind,
      step: input.step,
      ...facts,
      ...(!input.error && input.status
        ? { errorClass: "HttpStatus", message: `HTTP request answered ${String(input.status)}.` }
        : {}),
      ...(!input.error && input.guardRule
        ? { errorClass: "GuardRefusal", message: `Request refused by ${input.guardRule}.` }
        : {}),
      ...(input.kind === "console"
        ? {
            message: safeConsoleMessage(
              input.error instanceof Error ? input.error.message : "",
            ).slice(0, 300),
          }
        : {}),
      ...(input.url ? diagnosticRoute(input.method ?? "OTHER", input.url) : {}),
      ...(Number.isInteger(input.status) &&
      Number(input.status) >= 100 &&
      Number(input.status) <= 599
        ? { status: input.status }
        : {}),
      ...(input.guardRule ? { guardRule: input.guardRule } : {}),
    });
  }
  recordStep(category: string, title: string, error: TestError): void {
    const summary = safeFailureSummary(error);
    const matcher = /^assertion (to[A-Za-z]+) failed/.exec(summary)?.[1];
    const action =
      /^(?:(?:locator|page)\.)?(click|dblclick|tap|fill|focus|press|goto|waitForResponse|waitForEvent|check|uncheck|selectOption)\b/i
        .exec(title)?.[1]
        ?.toLowerCase();
    const step = matcher
      ? `assertion ${matcher}`
      : action
        ? `browser ${action}`
        : ["fixture", "hook", "expect", "pw:api", "test.step"].includes(category)
          ? category
          : "test step";
    this.append({ testTitle: this.testTitle, kind: "failure", step, ...errorFacts(error) });
  }
  precondition(reason: string | undefined): void {
    this.append({
      testTitle: this.testTitle,
      kind: "precondition",
      state: "unavailable",
      step: "precondition",
      errorClass: "PreconditionUnavailable",
      message: approvedReasons.has(reason ?? "")
        ? reason
        : "Precondition unavailable; free text withheld.",
    });
  }
  captureTestInfo(
    info: Pick<TestInfo, "errors" | "annotations" | "status" | "expectedStatus">,
  ): void {
    for (const error of info.errors) this.record({ kind: "failure", step: "scenario", error });
    for (const annotation of info.annotations ?? [])
      if (["skip", "coverage-precondition"].includes(annotation.type))
        this.precondition(annotation.description);
    if (
      info.status === "skipped" &&
      !(info.annotations ?? []).some((annotation) =>
        ["skip", "coverage-precondition"].includes(annotation.type),
      )
    )
      this.precondition(undefined);
  }
  observeContext(context: BrowserContext, baseURL: string): void {
    if (this.observedContexts.has(context)) return;
    this.observedContexts.add(context);
    const observe = (page: import("@playwright/test").Page) => {
      page.on("console", (entry) => {
        if (entry.type() === "error")
          this.record({
            kind: "console",
            step: "console",
            error: new Error(entry.text()),
            url: entry.location().url || undefined,
          });
      });
      page.on("pageerror", (error) => this.record({ kind: "failure", step: "page error", error }));
      page.on("requestfailed", (request) => {
        let sameOrigin = false;
        try {
          sameOrigin = new URL(request.url()).origin === baseURL;
        } catch {
          /* Invalid URLs are recorded by the request guard. */
        }
        if (sameOrigin)
          this.record({
            kind: "request-failed",
            step: "browser request",
            method: request.method(),
            url: request.url(),
            error: Object.assign(new Error("Browser request failed; details withheld."), {
              classification:
                (
                  {
                    "net::ERR_ABORTED": "CANCELLED",
                    cancelled: "CANCELLED",
                    "Load request cancelled": "CANCELLED",
                    "net::ERR_CONNECTION_RESET": "ECONNRESET",
                    "net::ERR_CONNECTION_REFUSED": "ECONNREFUSED",
                    "net::ERR_TIMED_OUT": "TIMEOUT",
                  } as Record<string, string>
                )[request.failure()?.errorText ?? ""] ?? "OTHER",
            }),
          });
      });
    };
    for (const page of context.pages()) observe(page);
    context.on("page", observe);
  }
  recordPreconditionObservations(observed: {
    role?: "owner" | "manager" | "viewer";
    permissionPresent?: boolean;
    candidateCount?: number;
    selectionPresent?: boolean;
    optionalAreaPresent?: boolean;
    paymentPaid?: boolean;
    offeredCod?: boolean;
    offeredOnline?: boolean;
    statePresent?: boolean;
    sessionExpired?: boolean;
  }): void {
    const booleans = [
      "permissionPresent",
      "selectionPresent",
      "optionalAreaPresent",
      "paymentPaid",
      "offeredCod",
      "offeredOnline",
      "statePresent",
      "sessionExpired",
    ] as const;
    this.append({
      testTitle: this.testTitle,
      kind: "precondition",
      step: "precondition",
      state: "observed",
      errorClass: "PreconditionObservation",
      message: "Observed bounded precondition metadata.",
      observed: {
        ...(observed.role && ["owner", "manager", "viewer"].includes(observed.role)
          ? { role: observed.role }
          : {}),
        ...(Number.isSafeInteger(observed.candidateCount) &&
        Number(observed.candidateCount) >= 0 &&
        Number(observed.candidateCount) <= 10000
          ? { candidateCount: observed.candidateCount }
          : {}),
        ...Object.fromEntries(
          booleans
            .filter((key) => typeof observed[key] === "boolean")
            .map((key) => [key, observed[key]]),
        ),
      },
    });
  }
  recordPaymentMethods(value: unknown): void {
    const body =
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    const code = (raw: unknown) =>
      ["monobank", "liqpay", "wayforpay", "cod"].includes(String(raw))
        ? raw
        : raw === null
          ? null
          : "{withheld}";
    const reasons = [
      "zero_total",
      "no_methods_configured",
      "provider_unavailable",
      "currency_not_supported",
      "public_url_unavailable",
      "label_unavailable",
      "no_shipping_method",
      "shipping_not_cod",
      "carrier_no_cod",
      "store_pickup",
      "backorder_lines",
      "cod_amount_limit",
      "cod_profile_missing",
    ];
    this.append({
      testTitle: this.testTitle,
      kind: "precondition",
      step: "precondition",
      state: "observed",
      errorClass: "PaymentMethodPrecondition",
      message: "Observed bounded offered payment metadata.",
      methods: Array.isArray(body["methods"])
        ? body["methods"].slice(0, 20).map((value: unknown) => {
            const method =
              typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
            return {
              code: code(method["code"]),
              kind: ["online", "cod"].includes(String(method["kind"]))
                ? method["kind"]
                : "{withheld}",
            };
          })
        : [],
      reasons: Array.isArray(body["reasons"])
        ? body["reasons"].slice(0, 20).map((value: unknown) => {
            const reason =
              typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
            return {
              code: code(reason["code"]),
              reason: reasons.includes(String(reason["reason"])) ? reason["reason"] : "{withheld}",
            };
          })
        : [],
      manualFallback: body["manualFallback"] === true,
    });
  }
  recordShippingOffers(offers: readonly unknown[]): void {
    const code = (value: unknown) =>
      typeof value === "string" &&
      [
        "manual",
        "courier",
        "manual_courier",
        "manual_pickup",
        "store_pickup",
        "nova_post",
        "nova_post_branch",
        "nova-post",
      ].includes(value)
        ? value
        : "{withheld}";
    const reasons = [
      "inactive",
      "currency_not_offered",
      "country_required",
      "country_not_served",
      "provider_not_enabled",
      "pricing_invalid",
      "total_out_of_range",
    ];
    const exclusions = [
      "unavailable",
      "admin_method_not_observed",
      "admin_method_inactive",
      "cod_disabled",
      "carrier_mode",
      "provider_required",
      "store_pickup",
      "unsupported_directory",
      "offer_mismatch",
      "eligible",
    ];
    this.append({
      testTitle: this.testTitle,
      kind: "precondition",
      step: "precondition",
      state: "observed",
      errorClass: "ShippingPrecondition",
      message: "Bounded offered shipping metadata; no contact or address data.",
      offers: offers.slice(0, 20).map((value) => {
        const offer =
          typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
        return {
          methodCode: code(offer["methodCode"]),
          providerCode: offer["providerCode"] === null ? null : code(offer["providerCode"]),
          kind: ["address", "pickup_point", "store_pickup"].includes(String(offer["kind"]))
            ? offer["kind"]
            : "{withheld}",
          available: offer["available"] === true,
          reason: reasons.includes(String(offer["reason"])) ? offer["reason"] : null,
          exclusion: exclusions.includes(String(offer["exclusion"]))
            ? offer["exclusion"]
            : "{withheld}",
        };
      }),
    });
  }
}

export function diagnosticsFor(info: {
  config?: { metadata?: Record<string, unknown> };
  title?: string;
  project?: { name: string };
}): Diagnostics | undefined {
  const runId = info.config?.metadata?.["prodSmokeRunId"];
  return typeof runId === "string" && sensitiveProject(info.project?.name ?? "")
    ? new Diagnostics(runId, info.title ?? "Production runner")
    : undefined;
}

export function selectedDiagnosticProject(argv: readonly string[] = process.argv): boolean {
  const projects = argv.flatMap((argument, index) =>
    argument.startsWith("--project=")
      ? [argument.slice(10)]
      : argument === "--project"
        ? [argv[index + 1] ?? ""]
        : [],
  );
  return projects.length === 1 && sensitiveProject(projects[0] ?? "");
}
