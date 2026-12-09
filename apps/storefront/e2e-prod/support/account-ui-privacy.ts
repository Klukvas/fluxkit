import { activate } from "./mobile.ts";
import type { Page } from "@playwright/test";
import { expect } from "./fixtures.ts";
import type { Identity } from "./ledger.ts";
import { message, type SmokeLocale } from "./messages.ts";

export async function expectRegistrationNotice(page: Page, locale: SmokeLocale): Promise<void> {
  const notice = page
    .getByRole("main")
    .locator("p")
    .filter({
      has: page.getByRole("link", { name: message(locale, "notice.termsLink"), exact: true }),
    });
  await expect(notice).toContainText(
    message(locale, "notice.register", {
      terms: message(locale, "notice.termsLink"),
      privacy: message(locale, "notice.privacyLink"),
    }),
  );
  await expect(
    notice.getByRole("link", { name: message(locale, "notice.termsLink"), exact: true }),
  ).toHaveAttribute("href", `/${locale}/legal/terms`);
  await expect(
    notice.getByRole("link", { name: message(locale, "notice.privacyLink"), exact: true }),
  ).toHaveAttribute("href", `/${locale}/legal/privacy`);
  await expect(page.getByRole("main").getByRole("checkbox")).toHaveCount(0);
}

/** Every invalid deletion submission is consumed locally if a client regression attempts transport. */
export async function exerciseDeletionValidation(
  page: Page,
  baseURL: string,
  identity: Identity,
  locale: SmokeLocale,
): Promise<() => number> {
  let attempts = 0;
  await page.route(`${new URL("/store/account/delete", baseURL).href}*`, async (route) => {
    attempts += 1;
    await route.abort("blockedbyclient");
  });
  const form = page.getByRole("form", {
    name: message(locale, "account.data.delete.title"),
    exact: true,
  });
  const password = form.getByLabel(message(locale, "account.field.password"), { exact: true });
  const word = form.getByLabel(
    message(locale, "account.data.delete.wordLabel", {
      word: message(locale, "account.data.delete.word"),
    }),
    { exact: true },
  );
  const submit = form.getByRole("button", {
    name: message(locale, "account.data.delete.submit"),
    exact: true,
  });
  await word.fill(message(locale, "account.data.delete.word"));
  await activate(submit);
  await expect(password).toBeFocused();
  await expect(password).toHaveAttribute("aria-invalid", "true");
  expect(attempts, "No delete request is attempted without a password").toBe(0);
  await password.fill(identity.password);
  await word.fill("synthetic invalid confirmation");
  await activate(submit);
  await expect(
    form.getByText(message(locale, "account.data.delete.wordMismatch"), { exact: true }).first(),
  ).toBeVisible();
  await expect(word).toBeFocused();
  await expect(word).toHaveAttribute("aria-invalid", "true");
  expect((await password.inputValue()) === identity.password).toBe(true);
  expect(attempts, "No delete request is attempted with the wrong confirmation word").toBe(0);
  await password.fill("");
  await word.fill("");
  return () => attempts;
}
