import type { Page } from "@playwright/test";

const INTERRUPTED = /Navigation to "([^"]+)" is interrupted by another navigation to "([^"]+)"/;

/**
 * After the suite aborts the provider navigation, the browser still commits something on its own a moment
 * later: Chromium its error page, or the storefront itself moves to the same order page. A goto issued in
 * that window is interrupted (both seen live on Chromium and Pixel 7):
 * - interrupted by a navigation to the very URL we asked for: that navigation already does the job, wait for it;
 * - interrupted by anything else (the error page): navigate again, exactly once.
 */
export async function gotoAfterAbortedNavigation(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url);
  } catch (error) {
    const interrupted = error instanceof Error ? INTERRUPTED.exec(error.message) : null;
    if (!interrupted) throw error;
    const [, requested, replacement] = interrupted;
    if (requested !== undefined && requested === replacement) {
      await page.waitForURL(requested, { waitUntil: "load" });
      return;
    }
    await page.goto(url);
  }
}
