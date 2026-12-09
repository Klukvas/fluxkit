import { diagnosticsFor } from "./diagnostics.ts";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { basename } from "node:path";
import {
  AdminHarness,
  AdminUnavailable,
  ABSENT_ADMIN,
  EXPIRED_ADMIN,
  adminSessionResponse,
  adminSessionPrincipal,
} from "./admin.ts";
import { runSmokeFixture, SmokeFixture } from "./fixtures.ts";
import { configureTouch } from "./mobile.ts";
import {
  closeAdminContext,
  loadAdminState,
  openAdminContext,
  privateAdminFailure,
  refundLedgerPath,
} from "./admin-state.ts";
import { Ledger } from "./ledger.ts";
import { runtime } from "./runtime.ts";
import { sanitizeSensitiveErrors, sensitiveFailure } from "./privacy-policy.ts";

export { expect };
export const test = base.extend<{ admin: AdminHarness }>({
  admin: async ({ browser }, use, testInfo) => {
    const diagnostics = diagnosticsFor(testInfo);
    let context: BrowserContext | undefined;
    let admin: AdminHarness | undefined;
    let scenarioStarted = false;
    try {
      const config = runtime();
      const state = loadAdminState();
      diagnostics?.recordPreconditionObservations({ statePresent: !!state });
      test.skip(!state, ABSENT_ADMIN);
      const device = testInfo.project.use;
      context = await openAdminContext(browser, {
        baseURL: config.baseURL,
        storageState: state,
        serviceWorkers: "block",
        acceptDownloads: false,
        viewport: device.viewport ?? { width: 1280, height: 720 },
        userAgent: device.userAgent,
        deviceScaleFactor: device.deviceScaleFactor,
        hasTouch: device.hasTouch,
        isMobile: device.isMobile,
        locale: device.locale,
      });
      configureTouch(context, device.hasTouch ?? false);
      diagnostics?.observeContext(context, config.baseURL);
      const response = await adminSessionResponse(context, config.baseURL, diagnostics);
      diagnostics?.recordPreconditionObservations({ sessionExpired: response.status() === 401 });
      test.skip(response.status() === 401, EXPIRED_ADMIN);
      if (response.status() !== 200) throw new Error(sensitiveFailure);
      const who = await adminSessionPrincipal(response, config.baseURL, diagnostics);
      testInfo.annotations.push({ type: "admin-role", description: who.role });
      const runId = testInfo.config.metadata["prodSmokeRunId"] as unknown;
      if (typeof runId !== "string") throw new Error("Use the production config.");
      const existing =
        testInfo.project.name === "admin-refund"
          ? process.env["PROD_SMOKE_REFUND_LEDGER"]
          : undefined;
      if (testInfo.project.name === "admin-refund")
        diagnostics?.recordPreconditionObservations({ selectionPresent: !!existing });
      if (testInfo.project.name === "admin-refund")
        test.skip(
          !existing,
          "Refund requires explicit current-run ledger, order and minor-unit amount.",
        );
      const ledger = new Ledger(config, existing ? refundLedgerPath(existing) : undefined, runId);
      const tag = basename(ledger.path, ".json").replace(/^ledger-/, "smoke-");
      admin = new AdminHarness(
        context,
        config.baseURL,
        ledger,
        who,
        config.emailTemplate.replaceAll("{tag}", `${tag}-admin`),
        diagnostics,
      );
      await admin.install();
      await context.addInitScript((origin: string) => {
        if (location.origin === origin && !localStorage.getItem("fluxkit.admin.uiLocale"))
          localStorage.setItem("fluxkit.admin.uiLocale", "en");
      }, config.baseURL);
      scenarioStarted = true;
      await use(admin);
    } catch (error) {
      if (testInfo.expectedStatus !== "skipped" && !(error instanceof AdminUnavailable))
        diagnostics?.record({
          kind: "failure",
          step: scenarioStarted ? "scenario" : "fixture setup",
          error,
        });
      if (error instanceof AdminUnavailable) test.skip(true, error.message);
      // Playwright's own skip must remain a skip; never wrap the runner's control flow.
      if (testInfo.expectedStatus === "skipped") throw error;
      throw privateAdminFailure();
    } finally {
      try {
        await admin?.finish();
      } finally {
        try {
          await closeAdminContext(context);
        } finally {
          diagnostics?.captureTestInfo(testInfo);
          sanitizeSensitiveErrors(testInfo);
        }
      }
    }
  },
});

// Unlike the storefront auto fixture, this dependency cannot start until admin authentication
// and the mutation permission have passed. Skipped admin runs never create/clean a shopper cart.
export const codTest = test.extend<{ shopper: { smoke: SmokeFixture; page: Page } }>({
  shopper: [
    async ({ admin, context, hasTouch }, use, testInfo) => {
      admin.diagnostics?.recordPreconditionObservations({
        role: admin.who.role,
        permissionPresent:
          admin.who.role !== "viewer" && admin.who.permissions.includes("orders.write"),
      });
      test.skip(
        admin.who.role === "viewer" || !admin.who.permissions.includes("orders.write"),
        "Admin role lacks this area permission.",
      );
      const config = runtime();
      if (config.emailTemplate !== "qa+{tag}@example.com")
        throw new Error("Use the authorized synthetic contact template.");
      const runId = testInfo.config.metadata["prodSmokeRunId"] as unknown;
      if (typeof runId !== "string") throw new Error("Use the production config.");
      configureTouch(context, hasTouch);
      const diagnostics = diagnosticsFor(testInfo);
      diagnostics?.observeContext(context, config.baseURL);
      const smoke = new SmokeFixture(context, config, runId, diagnostics);
      smoke.ledger.assertComplete();
      await smoke.install();
      const page = await context.newPage();
      await runSmokeFixture(smoke, () => use({ smoke, page }), testInfo);
    },
    { timeout: 0 },
  ],
});
