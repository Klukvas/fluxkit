import { randomUUID } from "node:crypto";
import { relative, resolve } from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
  TestStep,
} from "@playwright/test/reporter";
import { clsUnavailableReason } from "./support/public-html.ts";
import {
  approvedReasons,
  Diagnostics,
  safeFailureSummary,
  selectedDiagnosticProject,
} from "./support/diagnostics.ts";
export { safeFailureSummary } from "./support/diagnostics.ts";
import { operatorInstruction, sensitiveProject } from "./support/privacy-policy.ts";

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
  private config: FullConfig | undefined;
  private diagnosticsEnabled = selectedDiagnosticProject();
  private readonly fallbackRunId = `runner-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  private pending: ((recorder: (title: string) => Diagnostics) => void)[] = [];
  private defer(title: string, input: Parameters<Diagnostics["record"]>[0]): void {
    this.pending = [...this.pending, (recorder) => recorder(title).record(input)];
  }
  onStepEnd(test: TestCase, _result: TestResult, step: TestStep): void {
    if (step.error) {
      const error = step.error;
      this.pending = [
        ...this.pending,
        (recorder) => recorder(test.title).recordStep(step.category, step.title, error),
      ];
    }
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.config = config;
    this.diagnosticsEnabled =
      selectedDiagnosticProject() ||
      suite.allTests().some((test) => sensitiveProject(test.parent?.project()?.name ?? ""));
    this.listing = process.argv.includes("--list");
    this.discovered = suite.allTests().length;
    if (this.listing)
      for (const test of suite.allTests()) process.stdout.write(`DISCOVERED ${this.label(test)}\n`);
  }

  onTestBegin(test: TestCase): void {
    process.stdout.write(`START ${this.label(test)}\n`);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // Reporter and worker processes never update the same JSON concurrently: defer until onEnd.
    this.pending = [
      ...this.pending,
      (recorder) => {
        const diagnostics = recorder(test.title);
        for (const error of result.errors)
          diagnostics.record({ kind: "failure", step: "scenario", error });
        for (const annotation of test.annotations ?? [])
          if (["skip", "coverage-precondition"].includes(annotation.type))
            diagnostics.precondition(annotation.description);
        if (
          result.status === "skipped" &&
          !(test.annotations ?? []).some((annotation) =>
            ["skip", "coverage-precondition"].includes(annotation.type),
          )
        )
          diagnostics.precondition(undefined);
      },
    ];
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
    this.defer("Production runner", { kind: "failure", step: "runner", error });
    process.stdout.write(
      process.env["PROD_SMOKE_VERBOSE"] === "1"
        ? `GLOBAL ERROR ${safeFailureSummary(error)}${failureLocation(error)}\n`
        : "GLOBAL ERROR Details withheld; inspect private evidence.\n",
    );
  }

  onStdOut(chunk: string | Buffer): void {
    // Cleanup has its own strictly redacted outcome protocol. Ignore arbitrary browser/test/transport output.
    for (const line of chunk.toString().split("\n")) {
      if (line === operatorInstruction) {
        process.stdout.write(`${operatorInstruction}\n`);
        continue;
      }
      if (
        /^(?:account|order) smoke-[a-z0-9-]+: (?:session|login|lookup|cancel|delete|restore-password) \d{3}(?: retry-after (?:\d+|unknown))?$/.test(
          line,
        )
      )
        process.stdout.write(`${line}\n`);
    }
  }

  onEnd(result: FullResult): void {
    if (!this.listing && this.diagnosticsEnabled) {
      const rawRunId =
        this.config?.metadata["prodSmokeRunId"] ?? process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"];
      const runId =
        typeof rawRunId === "string" && /^[a-z0-9-]{5,80}$/.test(rawRunId)
          ? rawRunId
          : this.fallbackRunId;
      const recorder = (title: string) => new Diagnostics(runId, title);
      for (const operation of this.pending) operation(recorder);
      this.pending = [];
      const diagnostics = recorder("Production runner");
      process.stdout.write(`PRIVATE DIAGNOSTICS ${relative(process.cwd(), diagnostics.path)}\n`);
    }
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
