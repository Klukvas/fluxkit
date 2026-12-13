import type { Locator, Page } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * The shared phone field (2026-12-02) on the account profile, in a real browser: the caret, Backspace over a separator,
 * paste normalization and the switch to international entry are browser behaviour a unit test cannot see.
 * Only obviously fake numbers (+380 50 123 45 67 and +48 512 345 678).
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
  const country = page.getByLabel("Phone country", { exact: true });
  // The closed picker shows only the flag and the dial code; the select itself is transparent over that box.
  const pickerBox = page.locator("#profile-phone-country").locator("..");

  await expect(country).toHaveValue("UA");
  await expect(pickerBox).toContainText("+380");
  await expect(field).toHaveAttribute("placeholder", "(__) ___-__-__");
  await expect(field).toHaveAttribute("autocomplete", "tel");
  await expect(field).toHaveAttribute("inputmode", "tel");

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

  // A number with another country code, typed key by key, selects that country and keeps the national part.
  await field.fill("");
  await page.keyboard.type("+48512345678");
  await expect(country).toHaveValue("PL");
  await expect(pickerBox).toContainText("+48");
  await expect(field).toHaveValue("512 345 678");

  // +380 typed key by key returns to Ukraine and its mask.
  await field.fill("");
  await page.keyboard.type("+380501234567");
  await expect(country).toHaveValue("UA");
  await expect(field).toHaveValue("(50) 123-45-67");
});

test("the profile phone's country picker re-masks, detects pasted codes and saves E.164", async ({
  page,
  otherShopper,
}, testInfo) => {
  await openProfile(page, otherShopper, uniqueEmail(testInfo, "phone-country"));
  const field = page.getByLabel("Phone (optional)", { exact: true });
  const country = page.getByLabel("Phone country", { exact: true });

  // The shop's country first, then the preferred list; the options name the country and its code.
  const firstOptions = await country
    .locator("option")
    .evaluateAll((options) =>
      options.slice(0, 3).map((option) => (option as HTMLOptionElement).value),
    );
  expect(firstOptions).toEqual(["UA", "PL", "DE"]);
  await expect(country.locator('option[value="PL"]')).toHaveText(/Poland \+48$/);

  // Choosing a country by keyboard keeps the focus on the picker; the digits typed next follow that country's format.
  await country.focus();
  await country.selectOption("PL");
  await expect(country).toBeFocused();
  await field.focus();
  await page.keyboard.type("512345678");
  await expect(field).toHaveValue("512 345 678");

  // A full number with the international 00 prefix, pasted over a Ukrainian entry, selects its country.
  await country.selectOption("UA");
  await field.fill("0048 512 345 678");
  await expect(country).toHaveValue("PL");
  await expect(field).toHaveValue("512 345 678");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Your details were saved.")).toBeVisible();
  const me = await page.request.get("/store/account/me");
  expect(((await me.json()) as { customer: { phone: string | null } }).customer.phone).toBe(
    "+48512345678",
  );

  // The stored number comes back with its own country selected.
  await page.reload();
  await waitForHydration(page);
  await expect(page.getByLabel("Phone country", { exact: true })).toHaveValue("PL");
  await expect(page.getByLabel("Phone (optional)", { exact: true })).toHaveValue("512 345 678");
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

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`the phone country select fills the whole 44 px field row at ${String(viewport.width)} px`, async ({
    page,
    otherShopper,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await openProfile(
      page,
      otherShopper,
      uniqueEmail(testInfo, `phone-hit-${String(viewport.width)}`),
    );
    const select = page.locator("#profile-phone-country");
    const wrapper = select.locator("..");
    const selectBox = await select.boundingBox();
    const wrapperBox = await wrapper.boundingBox();
    const inputBox = await page.getByLabel("Phone (optional)", { exact: true }).boundingBox();
    if (selectBox === null || wrapperBox === null || inputBox === null) {
      throw new Error("the phone field is not rendered");
    }
    expect(selectBox.height).toBeGreaterThanOrEqual(44);
    expect(selectBox.height).toBeCloseTo(wrapperBox.height, 0);
    expect(selectBox.width).toBeCloseTo(wrapperBox.width, 0);
    expect(selectBox.height).toBeCloseTo(inputBox.height, 0);
  });
}
