import { relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from "@playwright/test/reporter";
import { requestSummary } from "./support/runtime.ts";
import { clsUnavailableReason } from "./support/public-html.ts";

const approvedReasons = new Set([
  "Bounded discovery found no physical low_stock variant whose own six-unit guest cart exposes a positive maxQuantity below six; no inventory/order is changed.",
  "No unavailable sellable SKU found in the live public catalog's bounded discovery; no inventory is changed for this check.",
  "No option facet available in the live catalog; no product type is changed.",
  "Nova Post pickup is not offered for this nonempty cart; real directory lookup is unavailable.",
  "The shop has email delivery disabled; reset requests are unavailable.",
  "No operator-attested unpublished product slug supplied; public discovery cannot distinguish unpublished from missing.",
  "No split-listing group in the bounded first public result page; no fixture is created.",
  "Saved-address checkout prefill needs an offered available UA courier; address-book lifecycle remains covered.",
  "The successful Nova Post city directory has no unique unambiguous Kyiv city; no carrier data is changed.",
  "The successful Nova Post pickup-point directory is empty for the selected Kyiv city; no carrier data or waybill is created.",
]);

/** Classify an error using fixed vocabulary only. Arbitrary messages, values and stacks stay private. */
export function safeFailureSummary(error: TestError): string {
  const diagnostic =
    stripVTControlCharacters(error.message ?? error.value ?? "").split(
      /(?:Call log:|# Page snapshot|# Test source|\n\s*at )/,
    )[0] ?? "";
  const firstLine = diagnostic.split("\n").find((line) => line.trim() !== "") ?? "";
  const matcher = /^(?:Error: )?expect\([^\n]*\)\.(?:not\.)?(to[A-Za-z]+)\(/m.exec(diagnostic)?.[1];
  const knownMatchers = new Set([
    "toBe",
    "toEqual",
    "toMatchObject",
    "toHaveLength",
    "toBeLessThan",
    "toBeLessThanOrEqual",
    "toBeGreaterThan",
    "toBeGreaterThanOrEqual",
    "toContain",
    "toMatch",
    "toHaveURL",
    "toHaveTitle",
    "toBeVisible",
    "toBeHidden",
    "toBeFocused",
    "toBeEnabled",
    "toBeDisabled",
    "toBeChecked",
    "toHaveCount",
    "toHaveText",
    "toContainText",
    "toHaveValue",
    "toHaveAttribute",
    "toHaveAccessibleName",
    "toBeInViewport",
    "toBeNull",
    "toBeDefined",
  ]);
  if (matcher && knownMatchers.has(matcher)) {
    const missing = diagnostic.includes("Error: element(s) not found") ? "; element not found" : "";
    const counts =
      matcher === "toHaveCount" || matcher === "toBe"
        ? /\nExpected: (\d{1,2})\nReceived:\s+(\d{1,2})(?:\n|$)/.exec(diagnostic)
        : null;
    const comparison =
      matcher === "toBeLessThan"
        ? /\nExpected: < (0(?:\.\d+)?|1)\nReceived:\s+(0(?:\.\d+)?|1)(?:\n|$)/.exec(diagnostic)
        : null;
    const attribution =
      comparison && /^Error: 0(?:\.\d+)? (?:FOOTER fk-site-footer|MAIN|HEADER)/m.test(diagnostic)
        ? "; layout-shift attribution=" +
          (diagnostic.includes("FOOTER fk-site-footer")
            ? "FOOTER"
            : diagnostic.includes("MAIN")
              ? "MAIN"
              : "HEADER")
        : "";
    return `assertion ${matcher} failed${missing}${counts ? `; expected=${counts[1]} received=${counts[2]}` : ""}${comparison ? `; limit<${comparison[1]} received=${comparison[2]}` : ""}${attribution}`;
  }
  const timedOut =
    /^(?:TimeoutError: |Error: )?(?:page|locator)\.(\w+): Timeout \d+ms exceeded/.exec(firstLine);
  const knownActions = new Set([
    "click",
    "dblclick",
    "tap",
    "fill",
    "focus",
    "evaluate",
    "press",
    "waitForResponse",
    "waitForEvent",
    "goto",
  ]);
  if (timedOut?.[1] && knownActions.has(timedOut[1])) return `timeout ${timedOut[1]}`;
  const guard =
    /Smoke network guard failed: (\d+) forbidden requests blocked; (\d+) guarded requests failed\./.exec(
      firstLine,
    );
  if (guard) {
    const routes = [
      ...diagnostic.matchAll(
        /^(?:Redirect blocked before browser follow|Browser request blocked|Browser request failed): (GET|HEAD|OPTIONS|POST|PATCH|DELETE|PUT) \S+ (\/\S*)$/gm,
      ),
    ].map((match) => {
      // Re-sanitize the path independently, omit the origin and every query/hash/body.
      const sanitized = requestSummary(
        match[1] ?? "OTHER",
        "https://smoke.invalid",
        match[2] ?? "/",
      );
      const [method, , path] = sanitized.split(" ");
      return `${method ?? "OTHER"} ${path ?? "/[redacted]"}`;
    });
    const imageTimeout = diagnostic
      .split("\n")
      .includes("Image transport timed out; no retry was attempted.");
    const transportClasses = [
      ...new Set(
        [
          ...diagnostic.matchAll(
            /^Transport failure class: (ECONNRESET|EPIPE|SOCKET_HANG_UP|ECONNREFUSED|TIMEOUT|RESPONSE_BODY|OTHER)\.$/gm,
          ),
        ].map((match) => match[1]),
      ),
    ];
    return `network guard: ${guard[1]} blocked, ${guard[2]} failed${routes.length ? `; ${routes.join("; ")}` : ""}${transportClasses.length ? `; transport=${transportClasses.join(",")}` : ""}${imageTimeout ? "; image transport timed out; no retry was attempted" : ""}`;
  }
  if (
    /response\.(?:text|body): Protocol error \(Network\.getResponseBody\): No resource with given identifier found/.test(
      diagnostic,
    )
  )
    return "browser response body unavailable after navigation";
  const staticHarnessErrors = new Set([
    "Password transition is unconfirmed; retain private ledger and do not replay.",
    "Checkout response was not captured. Keep private ledger; never replay uncertain placement.",
    "Set PROD_SMOKE_BASE_URL and PROD_SMOKE_EMAIL_TEMPLATE (containing {tag}).",
    "PROD_SMOKE_BASE_URL must be an HTTPS origin.",
    "PROD_SMOKE_EMAIL_TEMPLATE must be an email alias containing {tag}.",
    "Directory combobox has no controlled listbox.",
    "Directory result is not highlighted.",
    "Highlighted directory option has no text.",
    "Keyboard could not reach control within 100 Tab stops.",
    "Keyboard could not select available radio choice.",
    "No payment discovery response.",
    "Missing offered payment methods.",
    "Checkout requires an active durable capture.",
    "Browser write omitted the storefront CSRF header.",
    "Smoke browser write outside approved scope.",
  ]);
  const harnessMessage = firstLine.replace(/^Error: /, "");
  if (staticHarnessErrors.has(harnessMessage)) return harnessMessage;
  return "unclassified failure; inspect private artifacts";
}

function failureLocation(error: TestError): string {
  const location = error.location;
  if (
    !location ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    location.line > 1_000_000
  )
    return "";
  const file = relative(import.meta.dirname, resolve(location.file));
  // Only known suite source paths can reach stdout; arbitrary paths may contain customer data.
  if (
    !/^(?:tests\/(?:account(?:-profile|-ui)?|cart|checkout(?:-shipping|-ui)?|catalog(?:-advanced)?|public-(?:pages|navigation|rendering|search|product|home|contrast)|demo)\.prod\.ts|support\/(?:account-(?:ui(?:-profile|-privacy)?|guards)|checkout-assertions|catalog|journeys|keyboard|fixtures|guards|api|runtime|ledger|console|mobile(?:-navigation|-projects)?|public-(?:ui|html|contrast))\.ts)$/.test(
      file,
    )
  )
    return "";
  return ` at e2e-prod/${file}:${String(location.line)}`;
}

/** Raw Playwright errors, call logs and worker output can contain credentials. Private artifacts retain details. */
export default class ProductionReporter implements Reporter {
  private listing = false;
  private discovered = 0;

  onBegin(_config: FullConfig, suite: Suite): void {
    this.listing = process.argv.includes("--list");
    this.discovered = suite.allTests().length;
    if (this.listing)
      for (const test of suite.allTests()) process.stdout.write(`DISCOVERED ${this.label(test)}\n`);
  }

  onTestBegin(test: TestCase): void {
    process.stdout.write(`START ${this.label(test)}\n`);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    process.stdout.write(`${result.status.toUpperCase()} ${this.label(test)}\n`);
    for (const annotation of test.annotations ?? []) {
      if (annotation.type === "skip" && annotation.description === clsUnavailableReason) {
        process.stdout.write(`SKIP CLS: ${clsUnavailableReason}\n`);
        continue;
      }
      if (annotation.type === "unsupported-telemetry") {
        process.stdout.write(
          annotation.description ===
            "This engine does not expose layout-shift PerformanceObserver entries. CLS is not measured; viewport/overflow checks still run."
            ? "UNMEASURED CLS: layout-shift telemetry unavailable; geometry checks only.\n"
            : "UNMEASURED telemetry: details withheld; inspect private evidence.\n",
        );
      }
      if (["skip", "coverage-precondition"].includes(annotation.type)) {
        const reason = annotation.description;
        process.stdout.write(
          approvedReasons.has(reason ?? "")
            ? `PRECONDITION ${reason ?? ""}\n`
            : "PRECONDITION Reason withheld; inspect private evidence.\n",
        );
      }
    }
    if (["failed", "timedOut", "interrupted"].includes(result.status)) {
      if (process.env["PROD_SMOKE_VERBOSE"] === "1") {
        const errors = result.errors.length ? result.errors : [{}];
        for (const [index, error] of errors.entries())
          process.stdout.write(
            `ERROR ${String(index + 1)} ${safeFailureSummary(error)}${failureLocation(error)}\n`,
          );
      }
      process.stdout.write(
        "Details withheld from terminal; inspect private apps/storefront/test-results-prod/artifacts/ and the private ledger. Never replay an uncertain write.\n",
      );
    }
  }

  onError(error: TestError): void {
    process.stdout.write(
      process.env["PROD_SMOKE_VERBOSE"] === "1"
        ? `GLOBAL ERROR ${safeFailureSummary(error)}${failureLocation(error)}\n`
        : "GLOBAL ERROR Details withheld; inspect private evidence.\n",
    );
  }

  onStdOut(chunk: string | Buffer): void {
    // Cleanup has its own strictly redacted outcome protocol. Ignore arbitrary browser/test/transport output.
    for (const line of chunk.toString().split("\n")) {
      if (
        /^(?:account|order) smoke-[a-z0-9-]+: (?:session|login|lookup|cancel|delete|restore-password) \d{3}(?: retry-after (?:\d+|unknown))?$/.test(
          line,
        )
      )
        process.stdout.write(`${line}\n`);
    }
  }

  onEnd(result: FullResult): void {
    process.stdout.write(
      this.listing
        ? `DISCOVERY COMPLETE: ${String(this.discovered)} scenarios; no live checks ran.\n`
        : `PRODUCTION SMOKE ${result.status.toUpperCase()}\n`,
    );
  }

  printsToStdio(): boolean {
    return true;
  }

  private label(test: TestCase): string {
    // Test titles are static English scenario descriptions in this suite; never interpolate contacts or credentials.
    const location = relative(process.cwd(), test.location.file);
    return `${test.title} (${location}:${String(test.location.line)})`;
  }
}
