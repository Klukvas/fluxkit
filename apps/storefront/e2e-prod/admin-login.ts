import { chromium } from "@playwright/test";
import { principal } from "./support/admin-policy.ts";
import { saveAdminState } from "./support/admin-state.ts";
import { runtime, safeURL } from "./support/runtime.ts";

async function main(): Promise<void> {
  if (process.env["DEBUG"] || process.env["PWDEBUG"])
    throw new Error("Debug output is refused for manual admin sign-in.");
  const { baseURL } = runtime();
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    baseURL,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  try {
    // Login is human-only. The helper never locates inputs, reads a request body/header or handles credentials.
    await context.route("**/*", async (route) => {
      const req = route.request();
      try {
        const url = safeURL(baseURL, req.url());
        if (!(
          (req.method() === "GET" &&
            (url.pathname.startsWith("/admin-ui") ||
              ["/admin/auth/me", "/admin/config"].includes(url.pathname))) ||
          (req.method() === "POST" && url.pathname === "/admin/auth/login" && !url.search)
        )) {
          await route.abort("blockedbyclient");
          return;
        }
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
        if (response.status() >= 300 && response.status() < 400) {
          await route.abort("blockedbyclient");
          return;
        }
        await route.fulfill({ response });
      } catch {
        await route.abort("blockedbyclient").catch(() => undefined);
      }
    });
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    const page = await context.newPage();
    const authenticated = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url() === `${baseURL}/admin/auth/me` &&
        response.status() === 200,
      { timeout: 300_000 },
    );
    process.stdout.write(
      "Sign in manually in the open admin window; the helper will save only the isolated session state.\n",
    );
    await page.goto(`${baseURL}/admin-ui`);
    const response = await authenticated;
    const who = principal((await response.json()) as unknown);
    await saveAdminState(context);
    process.stdout.write(`Role: ${who.role}\n`);
  } finally {
    await context.close();
    await browser.close();
  }
}
main().catch(() => {
  process.stderr.write("Manual admin sign-in failed; details withheld.\n");
  process.exitCode = 1;
});
