import { afterEach, describe, expect, it, vi } from "vitest";
import type { FullConfig, TestInfo } from "@playwright/test";
import {
  assertPrivateCapture,
  assertTestPaymentOrigin,
  assertAccountSelection,
  credentialProjectBlocked,
  safeAccountUiTitles,
  sanitizeSensitiveErrors,
  sensitiveProject,
  sensitiveFailure,
} from "./support/privacy-policy.ts";
import printBudget, { adminRunMaxFailures, batches } from "./budget.ts";
import { SmokeFixture, runSmokeFixture } from "./support/fixtures.ts";

const argv = process.argv;
afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const config = (use: object = {}, name = "payment") =>
  ({
    projects: [{ name, use: { trace: "off", screenshot: "off", video: "off", ...use } }],
  }) as unknown as FullConfig;

function startupConfig(name: string, use: object = {}, grep?: RegExp): FullConfig {
  return {
    workers: 1,
    maxFailures: /(?:^|-)admin-/.test(name) ? 1 : 0,
    projects: [
      {
        name,
        grep,
        retries: 0,
        repeatEach: 1,
        use: { trace: "off", screenshot: "off", video: "off", ...use },
      },
    ],
    reporter: [[new URL("reporter.ts", import.meta.url).pathname]],
    metadata: {},
  } as unknown as FullConfig;
}

describe("production credential and capture policy", () => {
  it("sets the actual config failure limit only when an admin project is selected", async () => {
    vi.stubEnv("PROD_SMOKE_BASE_URL", "https://smoke.invalid");
    vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
    for (const [name, expected] of [
      ["mobile-android-admin-shell", 1],
      ["catalog", 0],
    ] as const) {
      process.argv = ["node", "playwright", `--project=${name}`];
      vi.resetModules();
      const { default: actual } = await import("./playwright.config.ts");
      expect(actual.maxFailures).toBe(expected);
    }
  });
  it("stops admin runs after the first failure and rejects resolved CLI overrides", () => {
    for (const name of [
      "admin-readonly",
      "desktop-safari-admin-cod",
      "admin-refund",
      "mobile-android-admin-shell",
    ]) {
      expect(adminRunMaxFailures(["node", "playwright", `--project=${name}`])).toBe(1);
      expect(adminRunMaxFailures(["node", "playwright", "--project", name])).toBe(1);
      process.argv = ["node", "playwright", `--project=${name}`, "--max-failures=0"];
      expect(() =>
        printBudget({
          ...config({}, name),
          workers: 1,
          maxFailures: 0,
          projects: [
            {
              name,
              retries: 0,
              repeatEach: 1,
              use: { trace: "off", screenshot: "off", video: "off" },
            },
          ],
          reporter: [[new URL("reporter.ts", import.meta.url).pathname]],
          metadata: {},
        } as unknown as FullConfig),
      ).toThrow("Admin production smoke requires --max-failures=1");
    }
    expect(adminRunMaxFailures(["node", "playwright", "--project=catalog"])).toBe(0);
    expect(adminRunMaxFailures(["node", "playwright", "--project=mobile-android-payment"])).toBe(0);
  });
  it("treats the Pixel admin shell as sensitive and refuses capture overrides", () => {
    const name = "mobile-android-admin-shell";
    expect(sensitiveProject(name)).toBe(true);
    expect(() => assertPrivateCapture(config({ trace: "on" }, name), name)).toThrow(
      "capture overrides",
    );
  });
  it("requires exact human TEST-origin attestation for every invoice/refund project", () => {
    const baseURL = "https://smoke.invalid";
    vi.stubEnv("PROD_SMOKE_BASE_URL", baseURL);
    for (const project of [
      "payment",
      "desktop-safari-payment",
      "mobile-ios-payment",
      "mobile-android-payment",
      "payment-operator",
      "admin-refund",
    ]) {
      for (const attestation of [
        undefined,
        "",
        "https://other.invalid",
        `${baseURL}/`,
        `${baseURL}/path`,
        "https://www.smoke.invalid",
      ]) {
        vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", attestation);
        expect(() => assertTestPaymentOrigin(project, baseURL)).toThrow(
          "PROD_SMOKE_TEST_PAYMENT_ORIGIN",
        );
      }
      vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", baseURL);
      expect(() => assertTestPaymentOrigin(project, baseURL)).not.toThrow();
      vi.stubEnv("PROD_SMOKE_BASE_URL", `${baseURL}/`);
      expect(() => assertTestPaymentOrigin(project, baseURL)).toThrow(
        "PROD_SMOKE_TEST_PAYMENT_ORIGIN",
      );
      vi.stubEnv("PROD_SMOKE_BASE_URL", baseURL);
    }
    expect(() => assertTestPaymentOrigin("catalog", baseURL)).not.toThrow();
  });
  it("rechecks human TEST attestation when enabling the payment helper", () => {
    const baseURL = "https://smoke.invalid";
    vi.stubEnv("PROD_SMOKE_BASE_URL", baseURL);
    const fixture = {
      baseURL,
      config: { baseURL, emailTemplate: "qa+{tag}@example.com" },
      ledger: { checkouts: [], payments: [] },
      context: { pages: () => [{}], request: {} },
    } as unknown as SmokeFixture;
    for (const attestation of [undefined, "https://other.invalid"]) {
      vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", attestation);
      expect(() => SmokeFixture.prototype.enablePayment.call(fixture, "automatic")).toThrow(
        "PROD_SMOKE_TEST_PAYMENT_ORIGIN",
      );
    }
    vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", baseURL);
    expect(() => SmokeFixture.prototype.enablePayment.call(fixture, "automatic")).not.toThrow();
  });
  it.each([undefined, "", "true", "0", "01", "1 "])(
    "requires exact 1 credential opt-in, not %s",
    (value) => {
      vi.stubEnv("PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY", value);
      for (const prefix of ["", "desktop-safari-", "mobile-ios-", "mobile-android-"])
        for (const area of [
          "account-auth",
          "account-merge",
          "account-profile",
          "checkout-customer",
        ])
          expect(credentialProjectBlocked(`${prefix}${area}`)).toBe(true);
    },
  );
  it("permits all synthetic account projects only with exact human opt-in", () => {
    vi.stubEnv("PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY", "1");
    for (const prefix of ["", "desktop-safari-", "mobile-ios-", "mobile-android-"])
      for (const area of ["account-auth", "account-merge", "account-profile", "checkout-customer"])
        expect(credentialProjectBlocked(`${prefix}${area}`)).toBe(false);
    for (const name of [
      "account-ui",
      "desktop-safari-account-ui",
      "mobile-ios-account-ui",
      "mobile-android-account-ui",
    ])
      expect(() =>
        assertAccountSelection(
          { projects: [{ name, grep: /arbitrary/ }] } as unknown as FullConfig,
          name,
        ),
      ).not.toThrow();
    expect(() =>
      assertPrivateCapture(
        config({ storageState: "/private/state.json" }, "admin-readonly"),
        "admin-readonly",
      ),
    ).toThrow("storageState");
    process.argv = ["node", "playwright", "--headed"];
    expect(() =>
      assertPrivateCapture(config({ headless: false }, "payment-operator"), "payment-operator"),
    ).toThrow("PROD_SMOKE_PAYMENT_OPERATOR");
  });
  it.each([undefined, "1"])(
    "uses actual default/full account-ui selection and login budgets with opt-in %s",
    async (value) => {
      vi.stubEnv("PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY", value);
      vi.stubEnv("PROD_SMOKE_BASE_URL", "https://smoke.invalid");
      vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
      vi.resetModules();
      const { default: actual } = await import("./playwright.config.ts");
      const { batches: actualBatches } = await import("./budget.ts");
      for (const prefix of ["", "desktop-safari-", "mobile-ios-", "mobile-android-"]) {
        const name = `${prefix}account-ui`;
        const mobile = prefix.startsWith("mobile-");
        const expected =
          value === "1"
            ? mobile
              ? /@mobile/
              : undefined
            : mobile
              ? new RegExp(`(?=.*@mobile)(?=.*${safeAccountUiTitles.source})`)
              : safeAccountUiTitles;
        expect(actual.projects?.find((project) => project.name === name)?.grep).toEqual(expected);
        expect(actualBatches[name]?.login).toBe(value === "1" ? 2 : 0);
      }
    },
  );
  it("refuses every configured account/customer startup without opt-in and permits it with exact 1", () => {
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    for (const name of Object.keys(batches).filter((name) =>
      /(?:^|-)(?:account-(?:auth|merge|profile)|checkout-customer)$/.test(name),
    )) {
      process.argv = ["node", "playwright", `--project=${name}`];
      vi.stubEnv("PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY", undefined);
      expect(() => printBudget(startupConfig(name))).toThrow("A human must opt in");
      vi.stubEnv("PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY", "1");
      expect(() => printBudget(startupConfig(name))).not.toThrow();
    }
  });
  it("enforces exact human TEST attestation in actual project startup", () => {
    const baseURL = "https://smoke.invalid";
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.stubEnv("PROD_SMOKE_BASE_URL", baseURL);
    vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
    vi.stubEnv("PROD_SMOKE_PAYMENT_OPERATOR", "1");
    for (const name of [
      "payment",
      "desktop-safari-payment",
      "mobile-ios-payment",
      "mobile-android-payment",
      "payment-operator",
      "admin-refund",
    ]) {
      process.argv = ["node", "playwright", `--project=${name}`, "--headed"];
      for (const value of [undefined, "https://other.invalid"]) {
        vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", value);
        expect(() => printBudget(startupConfig(name, { baseURL, headless: false }))).toThrow(
          "PROD_SMOKE_TEST_PAYMENT_ORIGIN",
        );
      }
      vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", baseURL);
      expect(() => printBudget(startupConfig(name, { baseURL, headless: false }))).not.toThrow();
    }
  });
  it("refuses account-ui grep bypasses on every device without opt-in", () => {
    vi.stubEnv("PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY", undefined);
    for (const name of [
      "account-ui",
      "desktop-safari-account-ui",
      "mobile-ios-account-ui",
      "mobile-android-account-ui",
    ]) {
      const safe = name.startsWith("mobile-")
        ? new RegExp(`(?=.*@mobile)(?=.*${safeAccountUiTitles.source})`)
        : safeAccountUiTitles;
      expect(() => assertAccountSelection(startupConfig(name, {}, safe), name)).not.toThrow();
      expect(() => assertAccountSelection(startupConfig(name, {}, /.*/), name)).toThrow(
        "audited credential-free selection",
      );
    }
  });
  it("retains private failure diagnostics for unrelated safe storefront projects", () => {
    expect(() =>
      assertPrivateCapture(
        config({ trace: "retain-on-failure", screenshot: "only-on-failure" }, "catalog"),
        "catalog",
      ),
    ).not.toThrow();
  });
  it.each([
    "account-auth",
    "desktop-safari-account-merge",
    "mobile-ios-account-profile",
    "mobile-android-checkout-customer",
  ])("blocks legacy credential journey %s", (name) => {
    expect(credentialProjectBlocked(name)).toBe(true);
    process.argv = ["node", "playwright", `--project=${name}`];
    expect(() =>
      printBudget({
        ...config({}, name),
        workers: 1,
        projects: [{ name, use: {}, retries: 0, repeatEach: 1 }],
        reporter: [[new URL("reporter.ts", import.meta.url).pathname]],
        metadata: {},
      } as unknown as FullConfig),
    ).toThrow("A human must opt in with PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY=1");
  });
  it.each(["account-email", "account-ui", "checkout-guest", "payment", "admin-readonly"])(
    "retains safe selection %s",
    (name) => expect(credentialProjectBlocked(name)).toBe(false),
  );
  it("selects audited account shell cases without selecting credential fields", () => {
    expect(
      safeAccountUiTitles.test(
        "account-ui Ukrainian sign-in fits a short viewport at 390px @mobile",
      ),
    ).toBe(true);
    expect(
      safeAccountUiTitles.test(
        "account-ui switching auth forms preserves one modal entry over /en/catalog",
      ),
    ).toBe(true);
    for (const title of [
      "sign-in modal preserves background, keyboard focus and history at 390px @mobile",
      "en login posts locally without putting credentials in URLs",
      "delayed scripts keep an early auth submission out of URLs and transport",
      "full-page sign-in replaces the focused generic summary after repeated failures with separate aliases",
      "future unsafe account scenario",
    ])
      expect(safeAccountUiTitles.test(title)).toBe(false);
  });
  it.each([
    { trace: "on" },
    { trace: { mode: "retain-on-failure" } },
    { screenshot: "only-on-failure" },
    { video: { mode: "on" } },
    { storageState: "/private/state.json" },
  ])("rejects effective capture/global session override %o", (use) =>
    expect(() => assertPrivateCapture(config(use), "payment")).toThrow("capture overrides"),
  );
  it("requires both explicit operator flags and effective headed launch", () => {
    process.argv = ["node", "playwright", "--headed"];
    expect(() =>
      assertPrivateCapture(config({ headless: false }, "payment-operator"), "payment-operator"),
    ).toThrow("effective --headed");
    vi.stubEnv("PROD_SMOKE_PAYMENT_OPERATOR", "1");
    expect(() =>
      assertPrivateCapture(config({ headless: true }, "payment-operator"), "payment-operator"),
    ).toThrow();
    expect(() =>
      assertPrivateCapture(
        config({ headless: false, launchOptions: { headless: true } }, "payment-operator"),
        "payment-operator",
      ),
    ).toThrow();
    expect(() =>
      assertPrivateCapture(config({ headless: false }, "payment-operator"), "payment-operator"),
    ).not.toThrow();
    process.argv = ["node", "playwright"];
    expect(() =>
      assertPrivateCapture(config({ headless: false }, "payment-operator"), "payment-operator"),
    ).toThrow();
  });
  it("strips locator values, stacks and error snapshots before artifact recording", () => {
    const info = {
      errors: [
        {
          message: "private-token",
          stack: "private-stack",
          value: "private-value",
          errorContext: "private-snapshot",
        },
      ],
    } as unknown as Pick<TestInfo, "errors">;
    sanitizeSensitiveErrors(info);
    expect(info.errors).toEqual([{ message: sensitiveFailure }]);
  });
  it("sanitizes recorded body errors when Playwright use and every teardown resolve", async () => {
    const info = {
      errors: [
        { message: "private-token", stack: "private-stack", errorContext: "private-snapshot" },
      ],
      project: { name: "payment" },
    } as unknown as Pick<TestInfo, "errors" | "project">;
    const smoke = {
      paymentEnabled: true,
      settle: vi.fn().mockResolvedValue(undefined),
      cleanupCart: vi.fn().mockResolvedValue(undefined),
      cleanup: vi.fn().mockResolvedValue(undefined),
      assertNoEgress: vi.fn(),
    };
    await expect(runSmokeFixture(smoke, async () => undefined, info)).resolves.toBeUndefined();
    expect(info.errors).toEqual([{ message: sensitiveFailure }]);
    expect(smoke.cleanup).toHaveBeenCalledOnce();
    expect(smoke.assertNoEgress).toHaveBeenCalledOnce();
  });
  it.each(["settle", "cleanupCart", "cleanup", "assertNoEgress"] as const)(
    "keeps %s exceptions private while finishing remaining teardown",
    async (operation) => {
      const info = {
        errors: [{ message: "private-body" }],
        project: { name: "payment" },
      } as unknown as Pick<TestInfo, "errors" | "project">;
      const smoke = {
        paymentEnabled: true,
        settle: vi.fn().mockResolvedValue(undefined),
        cleanupCart: vi.fn().mockResolvedValue(undefined),
        cleanup: vi.fn().mockResolvedValue(undefined),
        assertNoEgress: vi.fn(),
      };
      smoke[operation].mockImplementation(() => {
        throw new Error("private-teardown-token");
      });
      await expect(runSmokeFixture(smoke, async () => undefined, info)).rejects.toThrow(
        sensitiveFailure,
      );
      expect(info.errors).toEqual([{ message: sensitiveFailure }]);
      expect(smoke.cleanup).toHaveBeenCalledOnce();
      expect(smoke.assertNoEgress).toHaveBeenCalledOnce();
    },
  );
});
