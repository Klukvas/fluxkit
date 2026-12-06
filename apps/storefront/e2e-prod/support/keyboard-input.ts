import type { Page } from "@playwright/test";
import { hasTouch } from "./mobile.ts";

/** Safari's real Option+Tab includes links/buttons when full keyboard access is disabled. */
export async function pressTab(page: Page, reverse = false): Promise<void> {
  const safari =
    page.context().browser()?.browserType().name() === "webkit" && !(await hasTouch(page));
  await page.keyboard.press(`${safari ? "Alt+" : ""}${reverse ? "Shift+" : ""}Tab`);
}
