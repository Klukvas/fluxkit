import { activate } from "../support/mobile.ts";
import { expect, test } from "../support/fixtures.ts";
import { waitForStorefront } from "../support/catalog.ts";
import { message } from "../support/messages.ts";

test.use({ demoNoticeSeen: false });

const locale = "uk";

test(
  "a fresh visitor can dismiss the demo dialog and reload without it",
  { tag: "@mobile" },
  async ({ page }) => {
    await page.goto(`/${locale}`);
    const title = page.getByRole("heading", {
      name: message(locale, "demo.title"),
      exact: true,
    });
    await expect(title).toBeVisible();
    const dialog = page.getByRole("dialog").filter({ has: title });
    await expect(dialog).toBeVisible();
    await activate(
      dialog.getByRole("button", { name: message(locale, "demo.close"), exact: true }),
    );
    await expect(dialog).not.toBeVisible();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("fluxkit_demo_notice_seen")))
      .toBe("true");
    await page.reload();
    await waitForStorefront(page);
    await expect(dialog).not.toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("fluxkit_demo_notice_seen"))).toBe(
      "true",
    );
  },
);
