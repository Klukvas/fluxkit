import { mobileDevices } from "./support/mobile-projects.ts";
import { defineConfig, devices } from "@playwright/test";
import { adminRunMaxFailures, batches } from "./budget.ts";
import { runtime, resultsRoot } from "./support/runtime.ts";
import { sensitiveProject } from "./support/privacy-policy.ts";

const config = runtime();

export default defineConfig({
  globalSetup: "./budget.ts",
  testDir: "./tests",
  testMatch: "**/*.prod.ts",
  // Playwright clears only artifacts/. Ledger files in the parent survive this and future runs.
  outputDir: `${resultsRoot}/artifacts`,
  metadata: { prodSmokeRunId: process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"] },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  maxFailures: adminRunMaxFailures(),
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["./reporter.ts"]],
  use: {
    baseURL: config.baseURL,
    locale: "uk-UA",
    timezoneId: "Europe/Kyiv",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    serviceWorkers: "block",
    acceptDownloads: false,
  },
  projects: Object.entries(batches).map(([name, budget]) => ({
    name,
    testMatch: budget.file,
    ...(budget.grep ? { grep: budget.grep } : {}),
    use: {
      ...(sensitiveProject(name)
        ? { trace: "off" as const, screenshot: "off" as const, video: "off" as const }
        : {}),
      ...(name.startsWith("mobile-ios-")
        ? mobileDevices.ios
        : name.startsWith("mobile-android-")
          ? mobileDevices.android
          : name.startsWith("desktop-safari-")
            ? { ...devices["Desktop Safari"], browserName: "webkit" as const }
            : { ...devices["Desktop Chrome"], browserName: "chromium" as const }),
    },
  })),
});
