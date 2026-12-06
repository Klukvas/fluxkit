import type { Page } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { chooseSort, openAccountMenu, waitForHydration } from "../support/flows.ts";

const PASSWORD = "a long modal e2e password 123";

async function openSignIn(page: Page, locale = "en") {
  await waitForHydration(page);
  await openAccountMenu(page, locale === "en" ? "Account menu" : "Меню акаунта");
  await page
    .getByRole("banner")
    .getByRole("link", { name: locale === "en" ? "Sign in" : "Увійти", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: locale === "en" ? "Sign in" : "Вхід",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const width of [1280, 390]) {
  test(`header entry preserves the page, traps focus and supports Escape, Back and Forward at ${String(width)}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/en/p/demo-e-book");
    const background = page.locator("main h1");
    await expect(background).toHaveText("Demo E-book");
    const before = await background.elementHandle();
    const dialog = await openSignIn(page);
    await expect(page).toHaveURL(/\/en\/account\/login$/);
    await expect(background).toHaveText("Demo E-book");
    expect(await before?.evaluate((element) => element.isConnected)).toBe(true);
    await expect(dialog.getByRole("heading", { level: 1 })).toBeFocused();
    const labelledBy = await dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(await dialog.getByRole("heading", { level: 1 }).getAttribute("id")).toBe(labelledBy);
    for (const key of ["Tab", "Shift+Tab", "Tab", "Tab", "Tab", "Tab", "Tab", "Tab"]) {
      await page.keyboard.press(key);
      // Like the shared Dialog's keyboard regression: native Tab may visit browser controls
      // (activeElement becomes body), but must never focus the inert background page.
      const outside = await dialog.evaluate((element) => {
        const active = document.activeElement;
        return active !== null && active !== document.body && !element.contains(active);
      });
      expect(outside, "focus left the modal dialog for the page behind it").toBe(false);
    }
    expect(
      await page.locator("html").evaluate((element) => getComputedStyle(element).overflow),
    ).toBe("hidden");
    await page.mouse.click(1, 1);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/en\/p\/demo-e-book$/);
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Account menu" }),
    ).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Account menu" }),
    ).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Account menu" }),
    ).toBeFocused();
    expect(
      await page.locator("html").evaluate((element) => getComputedStyle(element).overflow),
    ).not.toBe("hidden");
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Account menu" }),
    ).toBeFocused();
    await page.goForward();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/p\/demo-e-book$/);
    await expect(dialog).toHaveCount(0);
  });
}

test("query-only Back before sign-in leaves dismissal correct after Forward reopening", async ({
  page,
}) => {
  await page.goto("/en/catalog");
  await waitForHydration(page);
  await chooseSort(page, "Price: low to high");
  await expect(page).toHaveURL(/\/en\/catalog\?sort=price_asc$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/en\/catalog$/);
  const dialog = await openSignIn(page);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/en\/catalog$/);
  await expect(dialog).toHaveCount(0);
  await page.goForward();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/en\/catalog$/);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Account menu" }),
  ).toBeFocused();
});

for (const path of ["/en", "/en/catalog", "/en/delivery-and-payment"]) {
  test(`switching account forms over ${path} keeps one modal entry`, async ({ page }) => {
    await page.goto(path);
    const origin = page.url();
    const background = page.locator("main h1");
    await expect(background).toHaveCount(1);
    const before = await background.elementHandle();
    const signIn = await openSignIn(page);
    await signIn.getByRole("link", { name: "Create an account", exact: true }).click();
    const register = page.getByRole("dialog", { name: "Create an account", exact: true });
    await expect(page).toHaveURL(/\/en\/account\/register$/);
    await expect(register).toBeVisible();
    await expect(register.getByRole("heading", { level: 1 })).toBeFocused();
    expect(await before?.evaluate((element) => element.isConnected)).toBe(true);

    await register.getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/account\/login$/);
    await expect(signIn).toBeVisible();
    await expect(signIn.getByRole("heading", { level: 1 })).toBeFocused();
    expect(await before?.evaluate((element) => element.isConnected)).toBe(true);

    if (path === "/en") {
      // Escape from registration also returns directly to the background.
      await signIn.getByRole("link", { name: "Create an account", exact: true }).click();
      await expect(register).toBeVisible();
      await page.keyboard.press("Escape");
    } else {
      await signIn.getByRole("button", { name: "Close", exact: true }).click();
    }
    await expect(page).toHaveURL(origin);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(background).toBeVisible();
  });
}

test('the header "Create an account" link opens a modal, while a direct visit is a full page', async ({
  page,
}) => {
  await page.goto("/en/catalog");
  await waitForHydration(page);
  await openAccountMenu(page);
  await page
    .getByRole("banner")
    .getByRole("link", { name: "Create an account", exact: true })
    .click();
  const register = page.getByRole("dialog", { name: "Create an account", exact: true });
  await expect(register).toBeVisible();
  await register.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/catalog$/);
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Account menu" }),
  ).toBeFocused();

  const response = await page.goto("/en/account/register");
  expect(response?.status()).toBe(200);
  expect(await response?.text()).not.toMatch(/<dialog[\s>]/);
  await waitForHydration(page);
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator('main input[name="email"]')).toBeVisible();

  await openAccountMenu(page);
  await page
    .getByRole("banner")
    .getByRole("link", { name: "Create an account", exact: true })
    .click();
  await waitForHydration(page);
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator('input[name="email"]')).toHaveCount(1);
});

for (const { from, link, to, title, dismiss } of [
  {
    from: "/en/account/login?next=%2Fen%2Fcheckout",
    link: "Create an account",
    to: "/en/account/register?next=%2Fen%2Fcheckout",
    title: "Create an account",
    dismiss: "Close",
  },
  {
    from: "/en/account/register",
    link: "Sign in",
    to: "/en/account/login",
    title: "Sign in",
    dismiss: "Escape",
  },
] as const) {
  test(`${dismiss} returns to the full-page form that opened ${title}`, async ({ page }) => {
    await page.goto(from);
    await waitForHydration(page);
    const origin = page.url();
    const opener = page.getByRole("main").getByRole("link", { name: link, exact: true });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(to);

    if (dismiss === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page).toHaveURL(origin);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
}

test("empty modal registration focuses its own email over the full-page registration form", async ({
  page,
}) => {
  await page.goto("/en/account/register");
  const signIn = await openSignIn(page);
  await signIn.getByRole("link", { name: "Create an account", exact: true }).click();
  const register = page.getByRole("dialog", { name: "Create an account", exact: true });
  await register.getByRole("button", { name: "Create an account", exact: true }).click();
  const email = register.locator('input[name="email"]');
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toBeFocused();
  await expect(register.getByLabel("Email", { exact: true })).toBeFocused();
  const backgroundEmail = page.locator('main input[name="email"]');
  await expect(backgroundEmail).toHaveCount(1);
  await expect(backgroundEmail).not.toHaveAttribute(
    "id",
    await email.evaluate((field) => field.id),
  );
});

test("Catalog receives heading focus after closing Sign in onto full-page registration", async ({
  page,
}) => {
  await page.goto("/en/account/register");
  await openSignIn(page);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/en/account/register");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  const header = page.getByRole("banner");
  await expect(header.getByRole("button", { name: "Account menu" })).toBeFocused();

  await header.getByRole("button", { name: "Categories", exact: true }).click();
  await header.getByRole("link", { name: "Catalog", exact: true }).click();
  await expect(page).toHaveURL("/en/catalog");
  await expect(page.locator("main h1")).toBeFocused();
});

for (const width of [320, 360, 390]) {
  test(`Ukrainian dialog fits a short dark viewport at ${String(width)}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 480 });
    await context.addCookies([
      { name: "fluxkit_theme", value: "dark", domain: "127.0.0.1", path: "/" },
    ]);
    await page.goto("/uk/catalog");
    const dialog = await openSignIn(page, "uk");
    const box = await dialog.boundingBox();
    if (box === null) throw new Error("The visible dialog has no bounding box");
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.width).toBeLessThanOrEqual(width);
    expect(box.height).toBeLessThanOrEqual(480);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const submit = dialog.getByRole("button", { name: "Увійти", exact: true });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport();
    const close = dialog.getByRole("button", { name: "Закрити", exact: true });
    await close.scrollIntoViewIfNeeded();
    await expect(close).toBeInViewport();
    const closeBox = await close.boundingBox();
    const headingBox = await dialog.getByRole("heading", { level: 1 }).boundingBox();
    if (closeBox === null || headingBox === null) throw new Error("Missing dialog controls");
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(closeBox.y - headingBox.y)).toBeLessThan(1);
    await expect(close).toHaveText("");
    await close.click();
    await expect(dialog).toHaveCount(0);
  });
}

test("the password eye reveals and masks the same field without submitting", async ({ page }) => {
  await page.goto("/en/catalog");
  const dialog = await openSignIn(page);
  const form = dialog.locator("form");
  await form.evaluate((element) => {
    element.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopPropagation();
      element.setAttribute("data-submitted", "");
    });
  });
  await dialog.getByLabel("Email", { exact: true }).fill("fixture@example.test");
  const input = dialog.getByLabel("Password", { exact: true });
  await input.fill(PASSWORD);
  const show = dialog.getByRole("button", { name: "Show password", exact: true });
  await expect(show).toHaveAttribute("aria-controls", await input.evaluate((field) => field.id));
  await expect(show).toHaveAttribute("aria-pressed", "false");
  await expect(input).toHaveAttribute("type", "password");
  await show.click();
  const hide = dialog.getByRole("button", { name: "Hide password", exact: true });
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(input).toHaveAttribute("type", "text");
  await expect(input).toHaveAttribute("autocomplete", "current-password");
  await expect(input).toHaveValue(PASSWORD);
  await expect(hide).toBeFocused();
  await hide.press("Space");
  await expect(input).toHaveAttribute("type", "password");
  await expect(input).toHaveValue(PASSWORD);
  await expect(show).toHaveAttribute("aria-pressed", "false");
  expect(await form.getAttribute("data-submitted")).toBeNull();
});

test("direct visits and reload keep the canonical full page, including next", async ({ page }) => {
  for (const path of ["/uk/account/login", "/en/account/login?next=%2Fen%2Fcheckout"]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    expect(await response?.text()).not.toMatch(/<dialog[\s>]/);
    await waitForHydration(page);
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(page.locator('main input[name="email"]')).toBeVisible();
  }
  // Activating the header link on the canonical login page never duplicates the form.
  await openAccountMenu(page);
  await page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await waitForHydration(page);
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator('input[name="email"]')).toHaveCount(1);
  await page.goto("/en/catalog");
  await openSignIn(page);
  await page.reload();
  await waitForHydration(page);
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator('main input[name="email"]')).toBeVisible();
});

test("failed sign-in keeps its error summary and focus inside the modal", async ({
  page,
}, testInfo) => {
  await page.goto("/en/catalog");
  const dialog = await openSignIn(page);
  const email = uniqueEmail(testInfo, "modal-refused");
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill("not the correct password");
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  const message = dialog.getByText("The email or password is not correct.");
  await expect(message).toHaveCount(1);
  // `has` is relative to each candidate: a dialog-scoped locator would seek a nested dialog.
  const summary = dialog.locator('div[tabindex="-1"]').filter({
    has: page.getByRole("alert").filter({ hasText: "The email or password is not correct." }),
  });
  await expect(summary).toHaveCount(1);
  await expect(summary).toBeFocused();
  await expect(dialog.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("Email", { exact: true })).toHaveValue(email);
  await expect(dialog.locator('[aria-invalid="true"]')).toHaveCount(0);
});

for (const dismissal of ["Close", "Back"] as const) {
  test(`field-error link preserves history and account-summary focus after ${dismissal}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: dismissal === "Back" ? "reduce" : "no-preference" });
    await page.goto("/en/catalog?sort=price_asc");
    const origin = page.url();
    const dialog = await openSignIn(page);
    const loginUrl = page.url();
    const historyLength = await page.evaluate(() => window.history.length);
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    const email = dialog.getByLabel("Email", { exact: true });
    const emailId = await email.evaluate((field) => field.id);
    const emailLink = dialog.locator(`a[href$="#${emailId}"]`);
    await expect(emailLink).toBeVisible();
    if (dismissal === "Back") {
      // Exercise an absolute same-document URL as well as the form's normal fragment-only href.
      await emailLink.evaluate((anchor) => {
        if (anchor instanceof HTMLAnchorElement) anchor.setAttribute("href", anchor.href);
      });
    }
    await emailLink.click();
    await expect(email).toBeFocused();
    await expect(page).toHaveURL(loginUrl);
    expect(await page.evaluate(() => window.history.length)).toBe(historyLength);
    if (dismissal === "Close") {
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
    } else {
      await page.goBack();
    }
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(origin);
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Account menu" }),
    ).toBeFocused();
  });
}

test("Close can be retried when a legacy fragment entry retains the dialog after Back", async ({
  page,
}) => {
  await page.goto("/en/catalog");
  const origin = page.url();
  const dialog = await openSignIn(page);
  const loginUrl = page.url();
  // Simulate a pre-existing fragment entry; new in-dialog anchor activations no longer create one.
  const emailId = await dialog.getByLabel("Email", { exact: true }).evaluate((field) => field.id);
  await page.evaluate((id) => {
    window.location.hash = id;
  }, emailId);
  await expect(page).toHaveURL(new URL(`#${emailId}`, loginUrl).href);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(loginUrl);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(origin);
});

test("successful header sign-in uses the form destination and updates the shared header", async ({
  page,
  otherShopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "modal-success");
  await otherShopper.register(email, PASSWORD);
  await page.goto("/en/catalog");
  const dialog = await openSignIn(page);
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account$/);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Account: Api" }),
  ).toBeVisible();
  await expect(page.locator("main h1")).toBeFocused();
});

test("successful modal registration does not leave an auth form in the back history", async ({
  page,
}, testInfo) => {
  await page.goto("/en/catalog");
  const signIn = await openSignIn(page);
  await signIn.getByRole("link", { name: "Create an account", exact: true }).click();
  const register = page.getByRole("dialog", { name: "Create an account", exact: true });
  await expect(register).toBeVisible();
  await register.getByLabel("Email", { exact: true }).fill(uniqueEmail(testInfo, "modal-register"));
  await register.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await register.getByRole("button", { name: "Create an account", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account$/);
  await expect(register).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/en\/catalog$/);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("checkout sign-in preserves its explicit return destination", async ({
  page,
  otherShopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "modal-checkout");
  await otherShopper.register(email, PASSWORD);
  await page.goto("/en/p/demo-e-book");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Add to cart", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /^Cart/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/en/checkout");
  await waitForHydration(page);
  const link = page.locator('main a[href="/en/account/login?next=%2Fen%2Fcheckout"]');
  await link.click();
  const dialog = page.getByRole("dialog", { name: "Sign in", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Create an account" })).toHaveAttribute(
    "href",
    "/en/account/register?next=%2Fen%2Fcheckout",
  );
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/checkout$/);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Account: Api" }),
  ).toBeVisible();
});

test("Forgot password clears the slot and its login link opens it again", async ({ page }) => {
  await page.goto("/en/catalog");
  const dialog = await openSignIn(page);
  await dialog.getByRole("link", { name: "Forgot your password?", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account\/forgot-password$/);
  await expect(dialog).toHaveCount(0);
  await page.locator('main a[href="/en/account/login"]').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/en\/account\/forgot-password$/);
  await expect(page.locator('main a[href="/en/account/login"]')).toBeFocused();
});

test("without JavaScript a direct login visit has the full form and no dialog", async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL, extraHTTPHeaders });
  try {
    const page = await context.newPage();
    const response = await page.goto("/uk/account/login");
    expect(response?.status()).toBe(200);
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(page.locator('main input[name="email"]')).toBeVisible();
    await expect(page.locator('main form[method="post"]')).toHaveCount(1);
  } finally {
    await context.close();
  }
});
