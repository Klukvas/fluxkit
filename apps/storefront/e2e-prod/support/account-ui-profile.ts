import { pressTab } from "./keyboard-input.ts";
import { hasTouch, mobileField, activate, choose } from "./mobile.ts";
import type { ShippingOptions } from "@fluxkit/api-client";
import type { Locator, Page } from "@playwright/test";
import { test, expect, type SmokeFixture } from "./fixtures.ts";
import { addProductToCart, openAvailableProduct } from "./catalog.ts";
import { escapeRegex, waitForShop } from "./journeys.ts";
import type { Identity } from "./ledger.ts";
import { message, type SmokeLocale } from "./messages.ts";

export async function exerciseProfilePhone(
  page: Page,
  smoke: SmokeFixture,
  identity: Identity,
  locale: SmokeLocale,
): Promise<void> {
  await page.goto(`/${locale}/account/profile`);
  await waitForShop(page, locale);
  await expectAccountNavigation(page, locale, "nav.account.profile");
  const phone = page.getByLabel(message(locale, "account.field.phoneOptional"), { exact: true });
  const country = page.getByLabel(message(locale, "checkout.field.phone.country"), { exact: true });
  await mobileField(phone, "tel");
  await expect(phone).toHaveAttribute("autocomplete", "tel");
  await expect(phone).toHaveAttribute("inputmode", "tel");
  await country.selectOption("UA");
  await phone.fill("");
  await phone.pressSequentially("0501234567");
  await expect(phone).toHaveValue("(50) 123-45-67");
  await placeCaret(phone, 6);
  await phone.press("Backspace");
  await expect(phone).toHaveValue("(50) 234-56-7");
  expect(await caret(phone)).toBeLessThan(6);
  await phone.pressSequentially("1");
  await expect(phone).toHaveValue("(50) 123-45-67");
  expect(await caret(phone)).toBe(6);
  await placeCaret(phone, 9);
  await phone.press("Backspace");
  await expect(phone).toHaveValue("(50) 124-56-7");
  expect(await caret(phone)).toBe(7);
  for (const input of ["+380 50 123 45 67", "380501234567", "050 123-45-67", "(050) 123 45 67"]) {
    await phone.fill(input);
    await expect(phone).toHaveValue("(50) 123-45-67");
  }
  await phone.fill("");
  await phone.pressSequentially("+48512345678");
  await expect(country).toHaveValue("PL");
  await expect(phone).toHaveValue("512 345 678");
  await country.selectOption("UA");
  await phone.fill("0048 512 345 678");
  await expect(country).toHaveValue("PL");
  await expect(phone).toHaveValue("512 345 678");
  // International examples above stay local; the only persisted contact is the ledger's synthetic number.
  await country.selectOption("UA");
  await phone.fill("");
  await phone.pressSequentially("5012");
  const short = page.getByText(message(locale, "checkout.field.phone.error.too_short"), {
    exact: true,
  });
  await expect(short).toHaveCount(0);
  await expect(phone).not.toHaveAttribute("aria-invalid", "true");
  if (await hasTouch(page)) await phone.blur();
  else await pressTab(page);
  await expect(short).toBeVisible();
  await expect(phone).toHaveAttribute("aria-invalid", "true");
  await phone.focus();
  await phone.press("End");
  await phone.pressSequentially("3");
  await expect(short).toHaveCount(0);
  await phone.fill(identity.phone);
  await page
    .getByLabel(message(locale, "account.field.firstName"), { exact: true })
    .fill(identity.firstName);
  await page
    .getByLabel(message(locale, "account.field.lastName"), { exact: true })
    .fill(identity.lastName);
  const [saved] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/store/account/me",
    ),
    activate(
      page.getByRole("button", { name: message(locale, "account.profile.save"), exact: true }),
    ),
  ]);
  expect(saved.status()).toBe(200);
  await expect(
    page.getByText(message(locale, "account.profile.saved"), { exact: true }),
  ).toBeVisible();
  const me = await smoke.api.json<{
    customer: { email: string; firstName: string; lastName: string; phone: string };
  }>("/store/account/me");
  expect(me.customer.email === identity.email).toBe(true);
  expect(me.customer.phone === identity.phone).toBe(true);
  expect(me.customer.firstName).toBe(identity.firstName);
  expect(me.customer.lastName).toBe(identity.lastName);
  await page.reload();
  await waitForShop(page, locale);
  await expect(country).toHaveValue("UA");
  await expect(phone).toHaveValue("(50) 123-45-67");
}

function caret(field: Locator): Promise<number | null> {
  return field.evaluate((input: HTMLInputElement) => input.selectionStart);
}
async function placeCaret(field: Locator, position: number): Promise<void> {
  await field.focus();
  await field.evaluate((input: HTMLInputElement, at) => input.setSelectionRange(at, at), position);
}

export async function rotateThroughUi(
  page: Page,
  smoke: SmokeFixture,
  identity: Identity,
  password: string,
  locale: SmokeLocale,
): Promise<Identity> {
  await page.goto(`/${locale}/account/profile`);
  await waitForShop(page, locale);
  const before = (await page.context().cookies()).find(
    (cookie) => cookie.name === "fluxkit_customer_session",
  );
  expect(Boolean(before?.value)).toBe(true);
  await page
    .getByLabel(message(locale, "account.field.currentPassword"), { exact: true })
    .fill(identity.password);
  await page
    .getByLabel(message(locale, "account.field.newPassword"), { exact: true })
    .fill(password);
  const updated = await smoke.rotatePassword(identity, password, async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (answer) =>
          answer.request().method() === "POST" &&
          new URL(answer.url()).pathname === "/store/account/change-password",
      ),
      activate(
        page.getByRole("button", { name: message(locale, "account.password.save"), exact: true }),
      ),
    ]);
    expect(response.status()).toBe(204);
  });
  await expect(
    page.getByText(message(locale, "account.password.saved"), { exact: true }),
  ).toBeVisible();
  const after = (await page.context().cookies()).find(
    (cookie) => cookie.name === "fluxkit_customer_session",
  );
  expect(Boolean(after?.value)).toBe(true);
  expect(after?.value === before?.value).toBe(false);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: message(locale, "account.profile.title"), exact: true }),
  ).toBeVisible();
  expect((await smoke.api.get("/store/account/me")).status()).toBe(200);
  return updated;
}

function addressRow(page: Page, street: string): Locator {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { level: 2, name: new RegExp(escapeRegex(street)) }),
    });
}
async function saveAddress(
  page: Page,
  street: string,
  locale: SmokeLocale,
  method: "POST" | "PATCH",
): Promise<void> {
  await page.getByLabel(message(locale, "checkout.field.city"), { exact: true }).fill("QA Smoke");
  await page.getByLabel(message(locale, "checkout.field.line1"), { exact: true }).fill(street);
  const [response] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === method &&
        /^\/store\/account\/addresses(?:\/[^/]+)?$/.test(new URL(answer.url()).pathname),
    ),
    activate(
      page.getByRole("button", { name: message(locale, "savedAddresses.save"), exact: true }),
    ),
  ]);
  expect(response.status()).toBe(method === "POST" ? 201 : 200);
  await expect(addressRow(page, street)).toBeVisible();
}
async function deleteAddress(page: Page, street: string, locale: SmokeLocale): Promise<void> {
  const row = addressRow(page, street);
  await activate(
    row.getByRole("button", { name: message(locale, "savedAddresses.delete"), exact: true }),
  );
  const confirm = page.getByRole("alertdialog", {
    name: message(locale, "savedAddresses.deleteTitle"),
    exact: true,
  });
  await expect(
    confirm.getByRole("button", { name: message(locale, "savedAddresses.cancel"), exact: true }),
  ).toBeFocused();
  const [response] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === "DELETE" &&
        /^\/store\/account\/addresses\/[^/]+$/.test(new URL(answer.url()).pathname),
    ),
    activate(
      confirm.getByRole("button", { name: message(locale, "savedAddresses.delete"), exact: true }),
    ),
  ]);
  expect(response.status()).toBe(204);
  await expect(row).toHaveCount(0);
}

export async function exerciseAddressBook(
  page: Page,
  smoke: SmokeFixture,
  identity: Identity,
  locale: SmokeLocale,
): Promise<void> {
  await page.goto(`/${locale}/account/addresses`);
  await expect(
    page.getByText(message(locale, "savedAddresses.empty"), { exact: true }),
  ).toBeVisible();
  const first = `QA Smoke ${identity.tag} 1`;
  const second = `QA Smoke ${identity.tag} 2`;
  const edited = `QA Smoke ${identity.tag} 3`;
  for (const street of [first, second]) {
    await activate(
      page.getByRole("button", { name: message(locale, "savedAddresses.add"), exact: true }),
    );
    await page
      .getByRole("combobox", { name: message(locale, "checkout.field.countryCode"), exact: true })
      .selectOption("UA");
    await saveAddress(page, street, locale, "POST");
  }
  await expect(
    addressRow(page, first).getByText(message(locale, "savedAddresses.default"), { exact: true }),
  ).toBeVisible();
  await activate(
    addressRow(page, second).getByRole("button", {
      name: message(locale, "savedAddresses.edit"),
      exact: true,
    }),
  );
  await saveAddress(page, edited, locale, "PATCH");
  await expect(addressRow(page, second)).toHaveCount(0);
  const [changed] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === "PATCH" &&
        /^\/store\/account\/addresses\/[^/]+$/.test(new URL(answer.url()).pathname),
    ),
    activate(
      addressRow(page, edited).getByRole("button", {
        name: message(locale, "savedAddresses.makeDefault"),
        exact: true,
      }),
    ),
  ]);
  expect(changed.status()).toBe(200);
  await expect(
    addressRow(page, edited).getByText(message(locale, "savedAddresses.default"), { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    addressRow(page, edited).getByText(message(locale, "savedAddresses.default"), { exact: true }),
  ).toBeVisible();
  await exerciseSavedCheckout(page, smoke, locale);
  await page.goto(`/${locale}/account/addresses`);
  await deleteAddress(page, edited, locale);
  await expect(
    addressRow(page, first).getByText(message(locale, "savedAddresses.default"), { exact: true }),
  ).toBeVisible();
  await deleteAddress(page, first, locale);
  await expect(
    page.getByText(message(locale, "savedAddresses.empty"), { exact: true }),
  ).toBeVisible();
  const book = await smoke.api.json<{ items: unknown[] }>("/store/account/addresses");
  expect(book.items).toHaveLength(0);
}

async function exerciseSavedCheckout(
  page: Page,
  smoke: SmokeFixture,
  locale: SmokeLocale,
): Promise<void> {
  await test.step("Populate a one-item physical cart for saved-address discovery", async () => {
    const selected = await openAvailableProduct(page, smoke.api, { locale });
    await addProductToCart(page, selected, locale);
  });
  const cart = await smoke.api.json<{ requiresShipping: boolean }>(`/store/cart?locale=${locale}`);
  expect(cart.requiresShipping, "Saved-address checkout requires a physical cart").toBe(true);
  const shipping = await smoke.api.json<ShippingOptions>(
    `/store/shipping/options?country=UA&locale=${locale}`,
  );
  const courier = shipping.options.find((option) => option.available && option.kind === "address");
  if (!courier) {
    test.info().annotations.push({
      type: "coverage-precondition",
      description:
        "Saved-address checkout prefill needs an offered available UA courier; address-book lifecycle remains covered.",
    });
    await test.step("Record that checkout prefill has no available courier precondition", async () => {
      const cleared = await smoke.api.fetch("/store/cart", { method: "DELETE" });
      expect(cleared.status()).toBe(204);
    });
    return;
  }
  let courierWasSelected = false;
  await test.step("Open delivery with a physical product and the offered courier without placing an order", async () => {
    await page.goto(`/${locale}/checkout`);
    await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
    const contact = page.locator("#checkout-section-contact-header");
    if ((await contact.getAttribute("aria-expanded")) !== "true") await activate(contact);
    await activate(
      page.getByRole("button", {
        name: message(locale, "checkout.section.continue.delivery"),
        exact: true,
      }),
    );
    const courierRadio = page.getByRole("radio", {
      name: new RegExp(`^${escapeRegex(courier.title)}`),
    });
    courierWasSelected = await courierRadio.isChecked();
    await choose(courierRadio);
  });
  await test.step("Check default prefill and native arrow navigation through saved and new addresses", async () => {
    const choices = page.getByRole("group", {
      name: message(locale, "savedAddresses.choice"),
      exact: true,
    });
    const radios = choices.getByRole("radio");
    await expect(radios).toHaveCount(3);
    const street = page.getByLabel(message(locale, "checkout.field.line1"), { exact: true });
    const defaultRadio = choices.getByRole("radio", { name: / 3(?:,|$)/ });
    if (!courierWasSelected) {
      // A deliberate method switch clears automatic prefill; choose the saved default explicitly.
      await expect(
        choices.getByRole("radio", { name: message(locale, "savedAddresses.new"), exact: true }),
      ).toBeChecked();
      await expect(street).toHaveValue("");
      await choose(defaultRadio);
    }
    await expect(defaultRadio).toBeChecked();
    await expect(street).toHaveValue(/ 3$/);
    await choose(radios.nth(0));
    await radios.nth(0).focus();
    if (await hasTouch(page)) await choose(radios.nth(1));
    else await page.keyboard.press("ArrowDown");
    if (!(await hasTouch(page))) await expect(radios.nth(1)).toBeFocused();
    await expect(radios.nth(1)).toBeChecked();
    const savedStreet = await street.inputValue();
    expect(savedStreet.startsWith("QA Smoke ") && / [13]$/.test(savedStreet)).toBe(true);
    const fresh = choices.getByRole("radio", {
      name: message(locale, "savedAddresses.new"),
      exact: true,
    });
    if (await hasTouch(page)) await choose(fresh);
    else await page.keyboard.press("ArrowDown");
    await expect(fresh).toBeChecked();
    if (!(await hasTouch(page))) await expect(fresh).toBeFocused();
    await expect(street).toHaveValue("");
    if (await hasTouch(page)) await choose(radios.nth(1));
    else await page.keyboard.press("ArrowUp");
    await expect(radios.nth(1)).toBeChecked();
    await expect(street).toHaveValue(savedStreet);
    await street.fill(`${savedStreet} local edit`);
    await expect(fresh).toBeChecked();
  });
  const cleared = await smoke.api.fetch("/store/cart", { method: "DELETE" });
  expect(cleared.status()).toBe(204);
}

export async function expectAccountNavigation(
  page: Page,
  locale: SmokeLocale,
  sectionKey: string,
): Promise<void> {
  const sections = page.getByRole("navigation", {
    name: message(locale, "nav.account.sections"),
    exact: true,
  });
  await expect(sections.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(
    sections.getByRole("link", { name: message(locale, sectionKey), exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const crumbs = page.getByRole("navigation", {
    name: message(locale, "breadcrumbs.label"),
    exact: true,
  });
  await expect(
    crumbs.getByRole("link", { name: message(locale, "breadcrumbs.home"), exact: true }),
  ).toHaveAttribute("href", `/${locale}`);
  await expect(
    crumbs.getByRole("link", { name: message(locale, "nav.account.overview"), exact: true }),
  ).toHaveAttribute("href", `/${locale}/account`);
  await expect(crumbs).toContainText(message(locale, sectionKey));
}
