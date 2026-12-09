import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestCase, TestResult } from "@playwright/test/reporter";
import ProductionReporter, { safeFailureSummary } from "./reporter.ts";
import { operatorInstruction } from "./support/privacy-policy.ts";
import { clsUnavailableReason } from "./support/public-html.ts";
import {
  novaPostCityUnavailable,
  novaPostPointsUnavailable,
} from "./support/checkout-assertions.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("prints only the exact fixed human payment instruction", () => {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const reporter = new ProductionReporter();
  reporter.onStdOut(
    `${operatorInstruction}\n${operatorInstruction} private-token\nhttps://payment.invalid/private-token\n`,
  );
  expect(stdout.mock.calls.flat().join("")).toBe(`${operatorInstruction}\n`);
});

const scenario = {
  title: "Checkout preserves private access",
  location: { file: "e2e-prod/tests/checkout.prod.ts", line: 18 },
  annotations: [],
} as unknown as TestCase;

describe("opt-in production failure summaries", () => {
  const secret = "PrivatePassword!";
  const email = "qa+private@example.com";
  const token = "private-access-token";
  const privateDetails = `
Locator: input[value="${secret}"]
Expected: "${email}"
Received: "${token}"
Call log:
  - fill("${secret}")
# Page snapshot
textbox "Password": ${secret}
# Test source
const requestBody = { email: "${email}", accessToken: "${token}" };
POST /store/account/login { password: "${secret}" }`;

  it.each([
    "Admin state absent: run the manual headed admin login helper.",
    "Admin session expired (401): repeat manual headed sign-in.",
    "Admin role lacks this area permission.",
    "Admin home automatically fetches an unscoped customer row; passive scope forbids this.",
    "No existing manual shipping method offers COD; configure an eligible fixture separately.",
    "Refund requires explicit current-run ledger, order and minor-unit amount.",
    "Refund requires the manager role.",
    "An existing product type is required for an owned draft.",
    "Admin paid-order observation unavailable; paid order retained in the private ledger.",
  ])(
    "prints the fixed admin precondition and rejects appended private detail: %s",
    (description) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const reporter = new ProductionReporter();
      for (const reason of [description, `${description} private-token`])
        reporter.onTestEnd(
          { ...scenario, annotations: [{ type: "skip", description: reason }] } as TestCase,
          { status: "skipped", errors: [] } as unknown as TestResult,
        );
      const output = stdout.mock.calls.flat().join("");
      expect(output).toContain(`PRECONDITION ${description}`);
      expect(output).toContain("PRECONDITION Reason withheld");
      expect(output).not.toContain("private-token");
    },
  );

  it.each([novaPostCityUnavailable, novaPostPointsUnavailable])(
    "prints the approved explicit carrier precondition (%s)",
    (description) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      new ProductionReporter().onTestEnd(
        { ...scenario, annotations: [{ type: "skip", description }] } as TestCase,
        { status: "skipped", errors: [] } as unknown as TestResult,
      );
      expect(stdout.mock.calls.flat().join("")).toContain(`PRECONDITION ${description}`);
    },
  );

  it.each([
    ["Error: expect(page).toHaveURL(expected) failed", "assertion toHaveURL failed"],
    ["Error: expect(locator).toHaveCount(expected) failed", "assertion toHaveCount failed"],
    [
      "Error: 0.658 FOOTER fk-site-footer\n\nexpect(received).toBeLessThan(expected)\nExpected: < 0.05\nReceived:   0.6576354679802956",
      "assertion toBeLessThan failed; limit<0.05 received=0.6576354679802956; layout-shift attribution=FOOTER",
    ],
    ["TimeoutError: locator.fill: Timeout 15000ms exceeded.", "timeout fill"],
    ["TimeoutError: locator.tap: Timeout 15000ms exceeded.", "timeout tap"],
    [
      "TimeoutError: page.waitForResponse: Timeout 15000ms exceeded while waiting for event response",
      "timeout waitForResponse",
    ],
  ])("classifies %s without disclosing dynamic evidence", (message, expected) => {
    expect(safeFailureSummary({ message: message + privateDetails })).toBe(expected);
  });

  it("reports only bounded numeric counts and fixed missing-element reasons", () => {
    expect(
      safeFailureSummary({
        message: "Error: expect(locator).toHaveCount(expected) failed\nExpected: 0\nReceived: 1\n",
      }),
    ).toBe("assertion toHaveCount failed; expected=0 received=1");
    expect(
      safeFailureSummary({
        message: "Error: expect(locator).toBeFocused() failed\nError: element(s) not found\n",
      }),
    ).toBe("assertion toBeFocused failed; element not found");
    expect(
      safeFailureSummary({
        message: `Error: expect(locator).toHaveCount(expected) failed\nExpected: 380501234567\nReceived: 123456789\n`,
      }),
    ).toBe("assertion toHaveCount failed");
    expect(
      safeFailureSummary({
        message:
          "Error: response.text: Protocol error (Network.getResponseBody): No resource with given identifier found\n",
      }),
    ).toBe("browser response body unavailable after navigation");
  });

  it("preserves approved static recovery guidance but never appends private context", () => {
    const guidance =
      "Checkout response was not captured. Keep private ledger; never replay uncertain placement.";
    expect(safeFailureSummary({ message: `Error: ${guidance}${privateDetails}` })).toBe(guidance);
    expect(safeFailureSummary({ message: `Error: ${guidance} ${secret}` })).toBe(
      "unclassified failure; inspect private artifacts",
    );
  });

  it.each([
    "//private.invalid/uk/catalog",
    "/\\private.invalid/uk/catalog",
    "/uk/catalog?password=secret#token",
    "/store/products/private-secret",
  ])("never prints a dynamic origin or query from %s", (path) => {
    const summary = safeFailureSummary({
      message: `Error: Smoke network guard failed: 1 forbidden requests blocked; 0 guarded requests failed.\nRedirect blocked before browser follow: GET https://private.invalid ${path}`,
    });
    expect(summary).not.toContain("private.invalid");
    expect(summary).not.toContain("secret");
    expect(summary).not.toContain("token");
  });

  it("keeps sanitized guard methods and paths while removing origins, queries and dynamic IDs", () => {
    const message = `Error: Smoke network guard failed: 2 forbidden requests blocked; 0 guarded requests failed. No blocked request was forwarded.
Redirect blocked before browser follow: GET https://user:${secret}@private.invalid /uk/catalog?token=${token}
Browser request blocked: POST https://private.invalid /store/cart/items/${token}
${privateDetails}`;
    expect(safeFailureSummary({ message })).toBe(
      "network guard: 2 blocked, 0 failed; GET /uk/catalog; POST /store/cart/items/[redacted]",
    );
  });

  it("reports the fixed image timeout reason without exposing the image URL or private error", () => {
    const message = `Error: Smoke network guard failed: 0 forbidden requests blocked; 1 guarded requests failed. No blocked request was forwarded.
Guarded request failed: GET https://private.invalid /_next/image; inspect the private ledger for uncertain writes.
Image transport timed out; no retry was attempted.
${privateDetails}`;
    expect(safeFailureSummary({ message })).toBe(
      "network guard: 0 blocked, 1 failed; image transport timed out; no retry was attempted",
    );
  });

  it.each([
    "ECONNRESET",
    "EPIPE",
    "SOCKET_HANG_UP",
    "ECONNREFUSED",
    "TIMEOUT",
    "RESPONSE_BODY",
    "OTHER",
  ])("reports only the fixed transport class %s", (classification) => {
    const message = `Error: Smoke network guard failed: 0 forbidden requests blocked; 1 guarded requests failed. No blocked request was forwarded.
Guarded request failed: GET https://private.invalid /_next/static/[redacted]; inspect the private ledger for uncertain writes.
Transport failure class: ${classification}.
${privateDetails}`;
    expect(safeFailureSummary({ message })).toBe(
      `network guard: 0 blocked, 1 failed; transport=${classification}`,
    );
  });

  it("rejects appended private transport context and classes from call logs", () => {
    expect(
      safeFailureSummary({
        message: `Smoke network guard failed: 0 forbidden requests blocked; 1 guarded requests failed.
Transport failure class: ECONNRESET. ${secret}
Transport failure class: ${email}.
Call log:
Transport failure class: EPIPE.`,
      }),
    ).toBe("network guard: 0 blocked, 1 failed");
  });

  it.each(["0", "true", ""])("withholds raw failure detail when verbose=%s", (verbose) => {
    vi.stubEnv("PROD_SMOKE_VERBOSE", verbose);
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    new ProductionReporter().onTestEnd(scenario, {
      status: "failed",
      errors: [{ message: `Error: expect(locator).toHaveCount(expected) failed${privateDetails}` }],
    } as TestResult);
    const output = stdout.mock.calls.flat().join("");
    expect(output).toContain("FAILED Checkout preserves private access");
    expect(output).not.toContain("ERROR 1");
    for (const value of [secret, email, token, "requestBody", "POST /store/account/login"])
      expect(output).not.toContain(value);
  });

  it("reports every failed error and global failure safely only when verbose=1", () => {
    vi.stubEnv("PROD_SMOKE_VERBOSE", "1");
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const reporter = new ProductionReporter();
    reporter.onTestEnd(scenario, {
      status: "failed",
      errors: [
        {
          message: `Error: expect(locator).toHaveAccessibleName(expected) failed${privateDetails}`,
          location: {
            file: new URL("tests/cart.prod.ts", import.meta.url).pathname,
            line: 76,
            column: 1,
          },
        },
        { message: `Error: ${secret} ${email} ${token}${privateDetails}` },
      ],
    } as TestResult);
    reporter.onError({
      message: `TimeoutError: locator.click: Timeout 15000ms exceeded.${privateDetails}`,
    });
    reporter.onStdOut(`${secret} ${email} ${token}`);
    reporter.onEnd({ status: "failed", startTime: new Date(), duration: 1 });
    const output = stdout.mock.calls.flat().join("");
    expect(output).toContain(
      "ERROR 1 assertion toHaveAccessibleName failed at e2e-prod/tests/cart.prod.ts:76",
    );
    expect(output).toContain("ERROR 2 unclassified failure; inspect private artifacts");
    expect(output).toContain("GLOBAL ERROR timeout click");
    expect(output).toContain("PRODUCTION SMOKE FAILED");
    for (const value of [
      secret,
      email,
      token,
      "requestBody",
      "POST /store/account/login",
      "Page snapshot",
      "Test source",
    ])
      expect(output).not.toContain(value);
  });

  it("withholds arbitrary source paths", () => {
    vi.stubEnv("PROD_SMOKE_VERBOSE", "1");
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    new ProductionReporter().onError({
      message: secret,
      location: { file: `/private/${secret}/${email}.ts`, line: 1, column: 1 },
    });
    expect(stdout.mock.calls.flat().join("")).not.toContain(secret);
    expect(stdout.mock.calls.flat().join("")).not.toContain(email);
  });

  it("does not classify assertion-like text appended only in private snapshots or source", () => {
    for (const separator of ["# Page snapshot", "# Test source", "Call log:"])
      expect(
        safeFailureSummary({
          message: `Private transport failure\n${separator}\nexpect(page).toHaveURL(expected)`,
        }),
      ).toBe("unclassified failure; inspect private artifacts");
  });
});

it("reports unmeasured CLS safely and withholds unrecognized telemetry descriptions", () => {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const reporter = new ProductionReporter();
  for (const description of [
    "This engine does not expose layout-shift PerformanceObserver entries. CLS is not measured; viewport/overflow checks still run.",
    "private email qa+secret@example.com token secret-token password Secret!",
  ])
    reporter.onTestEnd(
      { ...scenario, annotations: [{ type: "unsupported-telemetry", description }] } as TestCase,
      { status: "passed", errors: [] } as unknown as TestResult,
    );
  const output = stdout.mock.calls.flat().join("");
  expect(output).toContain(
    "UNMEASURED CLS: layout-shift telemetry unavailable; geometry checks only.",
  );
  expect(output).toContain("UNMEASURED telemetry: details withheld");
  for (const secret of ["qa+secret@example.com", "secret-token", "Secret!"])
    expect(output).not.toContain(secret);
});

it("prints only the fixed CLS skip reason and withholds arbitrary skip evidence", () => {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const reporter = new ProductionReporter();
  for (const description of [clsUnavailableReason, `${clsUnavailableReason} private-token`])
    reporter.onTestEnd(
      { ...scenario, annotations: [{ type: "skip", description }] } as TestCase,
      { status: "skipped", errors: [] } as unknown as TestResult,
    );
  const output = stdout.mock.calls.flat().join("");
  expect(output).toContain(`SKIP CLS: ${clsUnavailableReason}`);
  expect(output).toContain("PRECONDITION Reason withheld");
  expect(output).not.toContain("private-token");
});
