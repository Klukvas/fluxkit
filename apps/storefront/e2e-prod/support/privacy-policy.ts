import type { FullConfig, TestInfo } from "@playwright/test";

export const operatorInstruction = "Complete the TEST payment in the open browser window";
export const sensitiveFailure = "Sensitive production scenario failed; details withheld.";

export function sensitiveProject(name: string): boolean {
  return (
    /(?:^|-)payment(?:-operator)?$/.test(name) ||
    /(?:^|-)admin-(?:readonly|draft|cod|refund|shell)$/.test(name)
  );
}

export function assertTestPaymentOrigin(selected: string, baseURL: unknown): void {
  if (!(/(?:^|-)payment(?:-operator)?$/.test(selected) || selected === "admin-refund")) return;
  const attested = process.env["PROD_SMOKE_TEST_PAYMENT_ORIGIN"];
  if (!attested || attested !== baseURL || attested !== process.env["PROD_SMOKE_BASE_URL"])
    throw new Error(
      "A human must set PROD_SMOKE_TEST_PAYMENT_ORIGIN exactly to PROD_SMOKE_BASE_URL for the TEST-token deployment (origin only, no trailing slash).",
    );
}

/** Fixed category only: Playwright creates error-context.md even with copy prompts disabled. */
export function sanitizeSensitiveErrors(testInfo: Pick<TestInfo, "errors">): void {
  if (testInfo.errors.length)
    testInfo.errors.splice(0, testInfo.errors.length, { message: sensitiveFailure });
}

export function credentialEntryAllowed(): boolean {
  return process.env["PROD_SMOKE_ALLOW_CREDENTIAL_ENTRY"] === "1";
}

export function credentialProjectBlocked(name: string): boolean {
  if (credentialEntryAllowed()) return false;
  const area = name.replace(/^(?:desktop-safari-|mobile-(?:ios|android)-)/, "");
  return ["account-auth", "account-merge", "account-profile", "checkout-customer"].includes(area);
}

export function assertAccountSelection(config: FullConfig, selected: string): void {
  if (!selected.endsWith("account-ui") || credentialEntryAllowed()) return;
  const grep = config.projects.find((project) => project.name === selected)?.grep;
  const expected = selected.startsWith("mobile-")
    ? new RegExp(`(?=.*@mobile)(?=.*${safeAccountUiTitles.source})`)
    : safeAccountUiTitles;
  if (!(grep instanceof RegExp) || grep.source !== expected.source || grep.flags !== expected.flags)
    throw new Error(
      "Account UI requires its audited credential-free selection; do not override --grep.",
    );
}

// Exact audited credential-input-free titles. A new scenario needs an explicit audit before selection.
export const safeAccountUiTitles =
  /(?:switching auth forms preserves one modal entry over \/en(?:\/catalog|\/delivery-and-payment)?|Ukrainian sign-in fits a short viewport at (?:320|360|390)px|direct auth pages and reload keep a single canonical form and sanitize next|guest account gate preserves next including query and returns focus home|query-only Back and reopened sign-in keep dismissal at the catalog|auth form links preserve their return destination and restore opener focus)(?:\s+@mobile)?$/;

function disabled(value: unknown): boolean {
  return value === undefined || value === "off" || value === false;
}

/** Inspect resolved project use: CLI overrides have already been merged by global setup. */
export function assertPrivateCapture(config: FullConfig, selected: string): void {
  const project = config.projects.find((entry) => entry.name === selected);
  if (!project) throw new Error("Selected production project is missing.");
  const use = project.use;
  const trace = typeof use.trace === "object" ? use.trace.mode : use.trace;
  const screenshot = typeof use.screenshot === "object" ? use.screenshot.mode : use.screenshot;
  const video = typeof use.video === "object" ? use.video.mode : use.video;
  if (
    use.storageState ||
    (sensitiveProject(selected) && (!disabled(trace) || !disabled(screenshot) || !disabled(video)))
  )
    throw new Error("Production smoke refuses capture overrides and global storageState.");
  if (
    sensitiveProject(selected) &&
    (process.env["DEBUG"] ||
      process.env["PWDEBUG"] ||
      process.argv.some((argument) =>
        /^(?:--debug|--ui|--ui-host|--ui-port)(?:=|$)/.test(argument),
      ))
  )
    throw new Error("Production smoke refuses debugger and UI modes.");
  if (
    selected === "payment-operator" &&
    (process.env["PROD_SMOKE_PAYMENT_OPERATOR"] !== "1" ||
      !process.argv.includes("--headed") ||
      use.headless !== false ||
      use.launchOptions?.headless === true)
  )
    throw new Error(
      "Payment operator requires PROD_SMOKE_PAYMENT_OPERATOR=1 and effective --headed.",
    );
}
