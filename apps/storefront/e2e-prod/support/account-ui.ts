import { pressTab } from "./keyboard-input.ts";
import { hasTouch, pressOrTap, activate } from "./mobile.ts";
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";
import { waitForShop } from "./journeys.ts";
import { message, type SmokeLocale } from "./messages.ts";

export async function openAccountMenu(page: Page, locale: SmokeLocale): Promise<Locator> {
  const banner = page.getByRole("banner");
  const opener = banner.getByRole("button", {
    name: message(locale, "nav.account.menu"),
    exact: true,
  });
  await expect(opener).toBeVisible();
  if ((await opener.getAttribute("aria-expanded")) !== "true") await activate(opener);
  return banner;
}

export async function openSignIn(page: Page, locale: SmokeLocale): Promise<Locator> {
  await waitForShop(page, locale);
  const banner = await openAccountMenu(page, locale);
  await activate(
    banner.getByRole("link", { name: message(locale, "nav.account.signIn"), exact: true }),
  );
  const dialog = page.getByRole("dialog", {
    name: message(locale, "account.login.title"),
    exact: true,
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function expectModalFocus(page: Page, dialog: Locator): Promise<void> {
  const heading = dialog.getByRole("heading", { level: 1 });
  await expect(heading).toBeFocused();
  expect(await heading.getAttribute("id")).toBe(await dialog.getAttribute("aria-labelledby"));
  for (const key of (await hasTouch(page))
    ? []
    : ["Tab", "Shift+Tab", "Tab", "Tab", "Tab", "Tab", "Tab", "Tab"]) {
    await pressTab(page, key === "Shift+Tab");
    expect(
      await dialog.evaluate((element) => {
        const active = document.activeElement;
        return active !== null && active !== document.body && !element.contains(active);
      }),
      "Keyboard focus stays inside the modal",
    ).toBe(false);
  }
  expect(await page.locator("html").evaluate((element) => getComputedStyle(element).overflow)).toBe(
    "hidden",
  );
}

export async function expectEmptyAuthValidation(
  page: Page,
  form: Locator,
  locale: SmokeLocale,
  kind: "login" | "register",
): Promise<void> {
  const before = page.url();
  const length = await page.evaluate(() => history.length);
  await activate(
    form.getByRole("button", { name: message(locale, `account.${kind}.submit`), exact: true }),
  );
  const email = form.getByLabel(message(locale, "account.field.email"), { exact: true });
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toBeFocused();
  const id = await email.getAttribute("id");
  if (!id) throw new Error("Auth email field has no accessible id.");
  const link = form.locator(`a[href$="#${id}"]`);
  await expect(link).toBeVisible();
  await activate(link);
  await expect(email).toBeFocused();
  await expect(page).toHaveURL(before);
  expect(await page.evaluate(() => history.length)).toBe(length);
}

export async function exercisePasswordEye(
  form: Locator,
  locale: SmokeLocale,
  syntheticPassword: string,
): Promise<void> {
  const password = form.getByLabel(message(locale, "account.field.password"), { exact: true });
  await password.fill(syntheticPassword);
  const show = form.getByRole("button", {
    name: message(locale, "account.password.show"),
    exact: true,
  });
  await expect(show).toHaveAttribute("aria-controls", await password.evaluate((field) => field.id));
  await expect(show).toHaveAttribute("aria-pressed", "false");
  const page = form.page();
  if (page.context().browser()?.browserType().name() === "webkit" && !(await hasTouch(page))) {
    // Safari mouse activation does not focus a button; exercise its real keyboard path instead.
    await pressTab(page);
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
  } else await activate(show);
  await expect(password).toHaveAttribute("type", "text");
  const hide = form.getByRole("button", {
    name: message(locale, "account.password.hide"),
    exact: true,
  });
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  if (!(await hasTouch(form.page()))) await expect(hide).toBeFocused();
  await pressOrTap(hide, "Space");
  await expect(password).toHaveAttribute("type", "password");
  await expect(password).toHaveValue(syntheticPassword);
  await password.fill("");
}

export async function submitSignInForm(
  page: Page,
  form: Locator,
  identity: { email: string; password: string },
  locale: SmokeLocale,
  password = identity.password,
): Promise<number> {
  await form
    .getByLabel(message(locale, "account.field.email"), { exact: true })
    .fill(identity.email);
  await form.getByLabel(message(locale, "account.field.password"), { exact: true }).fill(password);
  const [response] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === "POST" &&
        new URL(answer.url()).pathname === "/store/account/login",
    ),
    activate(
      form.getByRole("button", { name: message(locale, "account.login.submit"), exact: true }),
    ),
  ]);
  return response.status();
}
