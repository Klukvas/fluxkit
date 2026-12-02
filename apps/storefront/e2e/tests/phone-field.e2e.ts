import type { Locator, Page } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * The shared phone field (2026-12-02) on the account profile, in a real browser: the caret, Backspace over a separator,
 * paste normalization and the switch to international entry are browser behaviour a unit test cannot see.
 * Only the repo's obviously fake numbers (+380 50 123 45 67, the UK drama range +44 7700 900xxx).
 */

const PASSWORD = "a long e2e password 123";

async function openProfile(
  page: Page,
  otherShopper: { register: (email: string, password: string) => Promise<unknown> },
  email: string,
) {
  await otherShopper.register(email, PASSWORD);
  await page.goto("/en/account/login");
  await waitForHydration(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account$/);
  await page.goto("/en/account/profile");
  await waitForHydration(page);
}

function caretOf(field: Locator): Promise<number | null> {
  return field.evaluate((input: HTMLInputElement) => input.selectionStart);
}

async function placeCaret(field: Locator, position: number): Promise<void> {
  await field.focus();
  await field.evaluate((input: HTMLInputElement, at) => input.setSelectionRange(at, at), position);
}

test("the profile phone field masks, keeps the caret and normalizes pasted numbers", async ({
  page,
  otherShopper,
}, testInfo) => {
  await openProfile(page, otherShopper, uniqueEmail(testInfo, "phone-mask"));
  const field = page.getByLabel("Phone (optional)", { exact: true });
  const prefix = page.locator("#profile-phone-prefix");

  await expect(prefix).toHaveText("+380");
  await expect(field).toHaveAttribute("placeholder", "(__) ___-__-__");
  await expect(field).toHaveAttribute("autocomplete", "tel");
  await expect(field).toHaveAttribute("inputmode", "tel");
  await expect(field).toHaveAttribute("aria-describedby", /profile-phone-prefix/);

  // Typed key by key with the trunk 0: dropped, the rest masked.
  await field.focus();
  await page.keyboard.type("0501234567");
  await expect(field).toHaveValue("(50) 123-45-67");

  // A digit deleted in the middle: the caret stays next to the digit before it, so typing puts it back in place.
  await placeCaret(field, 6);
  await page.keyboard.press("Backspace");
  await expect(field).toHaveValue("(50) 234-56-7");
  expect(await caretOf(field)).toBeLessThan(6);
  await page.keyboard.type("1");
  await expect(field).toHaveValue("(50) 123-45-67");
  expect(await caretOf(field)).toBe(6);

  // Backspace right after a separator deletes the digit before it.
  await placeCaret(field, 9);
  await page.keyboard.press("Backspace");
  await expect(field).toHaveValue("(50) 124-56-7");
  expect(await caretOf(field)).toBe(7);

  // Every way of writing the same number ends as the same text.
  for (const entry of ["+380 50 123 45 67", "380501234567", "050 123-45-67", "(050) 123 45 67"]) {
    await field.fill(entry);
    await expect(field).toHaveValue("(50) 123-45-67");
  }

  // A real clipboard paste over the whole number (select all, then paste) replaces it, calling code and all.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("+380 50 000-00-00"));
  await field.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+V");
  await expect(field).toHaveValue("(50) 000-00-00");

  // A + switches to international entry and hides the prefix; deleting it all brings the prefix back.
  await field.fill("");
  await expect(prefix).toBeVisible();
  await page.keyboard.type("+447700900123");
  await expect(field).toHaveValue(/^\+44 7700 900123$/);
  await expect(prefix).toHaveCount(0);
  await field.fill("");
  await expect(prefix).toBeVisible();

  // +380 typed key by key returns to the national form.
  await page.keyboard.type("+380501234567");
  await expect(field).toHaveValue("(50) 123-45-67");
  await expect(prefix).toBeVisible();
});

test("the profile phone is checked on blur, not while typing, and saved as E.164", async ({
  page,
  otherShopper,
}, testInfo) => {
  await openProfile(page, otherShopper, uniqueEmail(testInfo, "phone-save"));
  const field = page.getByLabel("Phone (optional)", { exact: true });
  const tooShort = page.getByText("The number is too short: check that every digit is there.");

  await field.focus();
  await page.keyboard.type("5012");
  await expect(tooShort).toHaveCount(0);
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Tab");
  await expect(tooShort).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");

  // The next keystroke clears the blur error; the number is completed and saved.
  await field.focus();
  await field.press("End");
  await page.keyboard.type("3");
  await expect(tooShort).toHaveCount(0);
  await page.keyboard.type("4567");
  await expect(field).toHaveValue("(50) 123-45-67");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Your details were saved.")).toBeVisible();

  const me = await page.request.get("/store/account/me");
  expect(me.status()).toBe(200);
  expect(((await me.json()) as { customer: { phone: string | null } }).customer.phone).toBe(
    "+380501234567",
  );

  await page.reload();
  await waitForHydration(page);
  await expect(page.getByLabel("Phone (optional)", { exact: true })).toHaveValue("(50) 123-45-67");
});
