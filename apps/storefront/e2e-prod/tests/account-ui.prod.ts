import { hasTouch, mobileField, reachable, desktopViewport, activate } from "../support/mobile.ts";
import type { Request } from "@playwright/test";
import { test, expect } from "../support/fixtures.ts";
import {
  expectEmptyAuthValidation,
  expectModalFocus,
  exercisePasswordEye,
  openAccountMenu,
  openSignIn,
  submitSignInForm,
} from "../support/account-ui.ts";
import { waitForShop } from "../support/journeys.ts";
import { message } from "../support/messages.ts";

for (const width of [1280, 390]) {
  test(
    `sign-in modal preserves background, keyboard focus and history at ${String(width)}px`,
    { tag: width === 390 ? ["@mobile"] : [] },
    async ({ page, smoke }) => {
      const locale = "en";
      await desktopViewport(page, { width, height: 800 });
      await page.goto(`/${locale}/catalog`);
      const background = page.locator("main h1");
      await expect(background).toBeVisible();
      const before = await background.elementHandle();
      const dialog = await test.step("Open sign-in over the current page", () =>
        openSignIn(page, locale));
      await expect(page).toHaveURL(/\/en\/account\/login$/);
      expect(await before?.evaluate((element) => element.isConnected)).toBe(true);
      await test.step("Trap keyboard focus and lock background scrolling", () =>
        expectModalFocus(page, dialog));
      await test.step("Reveal and mask the password without submitting", () =>
        exercisePasswordEye(
          dialog,
          locale,
          smoke.identity(`password-eye-${String(width)}`).password,
        ));
      await test.step("Validate empty sign-in without a network write or history entry", () =>
        expectEmptyAuthValidation(page, dialog, locale, "login"));
      if (await hasTouch(page)) await page.touchscreen.tap(1, 1);
      else await page.mouse.click(1, 1);
      await expect(dialog).toBeVisible();
      if (await hasTouch(page))
        await activate(
          dialog.getByRole("button", { name: message(locale, "account.modal.close"), exact: true }),
        );
      else await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(/\/en\/catalog$/);
      const opener = page
        .getByRole("banner")
        .getByRole("button", { name: message(locale, "nav.account.menu"), exact: true });
      await expect(opener).toBeFocused();
      expect(
        await page.locator("html").evaluate((element) => getComputedStyle(element).overflow),
      ).not.toBe("hidden");
      await page.goForward();
      await expect(dialog).toBeVisible();
      await page.goBack();
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
      await page.goForward();
      await activate(
        dialog.getByRole("button", { name: message(locale, "account.modal.close"), exact: true }),
      );
      await expect(page).toHaveURL(/\/en\/catalog$/);
      await expect(dialog).toHaveCount(0);
    },
  );
}

for (const path of ["/en", "/en/catalog", "/en/delivery-and-payment"]) {
  test(`switching auth forms preserves one modal entry over ${path}`, async ({ page }) => {
    const locale = "en";
    await page.goto(path);
    const origin = page.url();
    const before = await page.locator("main h1").elementHandle();
    const login = await test.step("Open sign-in and preserve the background", () =>
      openSignIn(page, locale));
    await activate(
      login.getByRole("link", { name: message(locale, "account.login.register"), exact: true }),
    );
    const register = page.getByRole("dialog", {
      name: message(locale, "account.register.title"),
      exact: true,
    });
    await expect(register).toBeVisible();
    await expect(register.getByRole("heading", { level: 1 })).toBeFocused();
    await test.step("Validate registration inside its own dialog", () =>
      expectEmptyAuthValidation(page, register, locale, "register"));
    expect(await before?.evaluate((element) => element.isConnected)).toBe(true);
    await activate(
      register.getByRole("link", { name: message(locale, "account.register.login"), exact: true }),
    );
    await expect(login).toBeVisible();
    await expect(login.getByRole("heading", { level: 1 })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(origin);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  });
}

for (const width of [320, 360, 390]) {
  test(
    `Ukrainian sign-in fits a short viewport at ${String(width)}px`,
    { tag: width === 390 ? ["@mobile"] : [] },
    async ({ page }) => {
      const locale = "uk";
      await desktopViewport(page, { width, height: 480 });
      await page.goto(`/${locale}/catalog`);
      const dialog = await test.step("Open sign-in over the current page", () =>
        openSignIn(page, locale));
      const box = await dialog.boundingBox();
      if (!box) throw new Error("The sign-in dialog has no visible bounds.");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
      expect(box.height).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const submit = dialog.getByRole("button", {
        name: message(locale, "account.login.submit"),
        exact: true,
      });
      await mobileField(
        dialog.getByLabel(message(locale, "account.field.email"), { exact: true }),
        "email",
      );
      await reachable(submit);
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport();
      const close = dialog.getByRole("button", {
        name: message(locale, "account.modal.close"),
        exact: true,
      });
      await close.scrollIntoViewIfNeeded();
      await expect(close).toBeInViewport();
      const closeBox = await close.boundingBox();
      if (!closeBox) throw new Error("The close control has no visible bounds.");
      expect(closeBox.width).toBeGreaterThanOrEqual(44);
      expect(closeBox.height).toBeGreaterThanOrEqual(44);
      await activate(close);
      await expect(dialog).toHaveCount(0);
    },
  );
}

test("direct auth pages and reload keep a single canonical form and sanitize next", async ({
  page,
}) => {
  for (const kind of ["login", "register"] as const) {
    await test.step(`Visit the canonical ${kind} page`, () => page.goto(`/en/account/${kind}`));
    await waitForShop(page, "en");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    const banner = await openAccountMenu(page, "en");
    await activate(
      banner.getByRole("link", {
        name: message("en", kind === "login" ? "nav.account.signIn" : "nav.account.register"),
        exact: true,
      }),
    );
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.locator('input[name="email"]')).toHaveCount(1);
  }
  await page.goto("/en/catalog");
  await openSignIn(page, "en");
  await page.reload();
  await waitForShop(page, "en");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.locator('main input[name="email"]')).toBeVisible();
  await page.goto("/en/account/login?next=%2Fen%2Faccount%2Flogin%2F");
  await waitForShop(page, "en");
  await expect(
    page
      .getByRole("main")
      .getByRole("link", { name: message("en", "account.login.register"), exact: true }),
  ).toHaveAttribute("href", "/en/account/register");
});

test("guest account gate preserves next including query and returns focus home", async ({
  page,
  smoke,
}) => {
  await test.step("Read the guest session probe through the guarded API", async () => {
    expect((await smoke.api.get("/store/account/me")).status()).toBe(401);
  });
  await page.goto("/en/account/orders?page=3");
  await expect(page).toHaveURL(/\/en\/account\/login\?next=%2Fen%2Faccount%2Forders%3Fpage%3D3$/);
  const dialog = page.getByRole("dialog", {
    name: message("en", "account.login.title"),
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: message("en", "account.login.register"), exact: true }),
  ).toHaveAttribute("href", "/en/account/register?next=%2Fen%2Faccount%2Forders%3Fpage%3D3");
  await activate(
    dialog.getByRole("button", { name: message("en", "account.modal.close"), exact: true }),
  );
  await expect(page).toHaveURL(/\/en$/);
  await expect(page.locator("main:focus, main h1:focus")).toHaveCount(1);
  await page.goto("/en/catalog");
  await page.goto("/en/account/orders?page=3");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/en\/catalog$/);
});

test.describe("native auth forms before hydration", () => {
  test.use({ javaScriptEnabled: false });
  for (const locale of ["en", "uk"] as const) {
    for (const kind of ["login", "register"] as const) {
      test(`${locale} ${kind} posts locally without putting credentials in URLs`, async ({
        page,
        smoke,
      }) => {
        const identity = smoke.identity(`native-${locale}-${kind}`);
        const path = `/${locale}/account/${kind}`;
        const urls: string[] = [];
        page.on("request", (request) => {
          urls.push(request.url(), request.headers()["referer"] ?? "");
        });
        await page.goto(path);
        await expect(page.locator('main form[method="post"]')).toHaveCount(1);
        await expect(page.locator("dialog[open]")).toHaveCount(0);
        await page
          .getByLabel(message(locale, "account.field.email"), { exact: true })
          .fill(identity.email);
        const password = page.getByLabel(message(locale, "account.field.password"), {
          exact: true,
        });
        await password.fill(identity.password);
        await test.step("Consume the attempted native submission locally and inspect its privacy contract", async () => {
          let resolveAttempt: (request: Request) => void = () => undefined;
          const attempted = new Promise<Request>((resolve) => {
            resolveAttempt = resolve;
          });
          // Intercept every subsequent document submission, even a regressed GET with credentials.
          // Subresources always return to the context guard; no attempted submission reaches transport.
          await page.route("**/*", async (route) => {
            const request = route.request();
            if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
              resolveAttempt(request);
              await route.abort("blockedbyclient");
            } else await route.fallback();
          });
          await password.press("Enter", { noWaitAfter: true });
          const request = await attempted;
          expect(request.method()).toBe("POST");
          const target = new URL(request.url());
          expect(target.origin === smoke.baseURL).toBe(true);
          expect(target.pathname === path).toBe(true);
          expect(target.search === "" && target.hash === "").toBe(true);
          const data = new URLSearchParams(request.postData() ?? "");
          expect(data.get("email") === identity.email).toBe(true);
          expect(data.get("password") === identity.password).toBe(true);
        });
        expect(
          urls.some(
            (url) =>
              /password=|firstName=|phone=/i.test(url) ||
              url.includes(identity.email) ||
              url.includes(encodeURIComponent(identity.email)) ||
              url.includes(identity.password),
          ),
        ).toBe(false);
      });
    }
  }
});

test("query-only Back and reopened sign-in keep dismissal at the catalog", async ({ page }) => {
  await test.step("Create and traverse a same-page query history entry", async () => {
    await page.goto("/en/catalog");
    await waitForShop(page, "en");
    const panel = page.getByRole("button", {
      name: new RegExp(`^${message("en", "search.sort.label")} `),
    });
    await activate(panel);
    await activate(
      page.getByRole("link", { name: message("en", "search.sort.price_asc"), exact: true }),
    );
    await expect(page).toHaveURL(/\/en\/catalog\?sort=price_asc$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/en\/catalog$/);
  });
  const dialog = await test.step("Open sign-in after query-only Back", () =>
    openSignIn(page, "en"));
  await test.step("Dismiss, reopen with Forward and dismiss again", async () => {
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/en\/catalog$/);
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/en\/catalog$/);
    await expect(
      page
        .getByRole("banner")
        .getByRole("button", { name: message("en", "nav.account.menu"), exact: true }),
    ).toBeFocused();
  });
});

test("auth form links preserve their return destination and restore opener focus", async ({
  page,
}) => {
  await test.step("Open registration over a canonical sign-in form with a checkout destination", async () => {
    await page.goto("/en/account/login?next=%2Fen%2Fcheckout");
    await waitForShop(page, "en");
    const opener = page
      .getByRole("main")
      .getByRole("link", { name: message("en", "account.login.register"), exact: true });
    await activate(opener);
    const dialog = page.getByRole("dialog", {
      name: message("en", "account.register.title"),
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/\/en\/account\/register\?next=%2Fen%2Fcheckout$/);
    await activate(
      dialog.getByRole("button", { name: message("en", "account.modal.close"), exact: true }),
    );
    await expect(page).toHaveURL(/\/en\/account\/login\?next=%2Fen%2Fcheckout$/);
    await expect(opener).toBeFocused();
  });
});

test("delayed scripts keep an early auth submission out of URLs and transport", async ({
  page,
  smoke,
}) => {
  const identity = smoke.identity("delayed-auth");
  const path = "/en/account/login";
  let releaseScripts: () => void = () => undefined;
  const scripts = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });
  await page.route("**/_next/static/**/*.js", async (route) => {
    await scripts;
    await route.fallback();
  });
  try {
    await test.step("Render the server form while hydration scripts are held", async () => {
      await page.goto(path, { waitUntil: "commit" });
      await expect(page.locator('main form[method="post"]')).toHaveCount(1);
      await page
        .getByLabel(message("en", "account.field.email"), { exact: true })
        .fill(identity.email);
      await page
        .getByLabel(message("en", "account.field.password"), { exact: true })
        .fill(identity.password);
    });
    await test.step("Abort and inspect the first attempted native document request", async () => {
      let resolveAttempt: (request: Request) => void = () => undefined;
      const attempted = new Promise<Request>((resolve) => {
        resolveAttempt = resolve;
      });
      await page.route("**/*", async (route) => {
        const request = route.request();
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          resolveAttempt(request);
          await route.abort("blockedbyclient");
        } else await route.fallback();
      });
      await page
        .getByLabel(message("en", "account.field.password"), { exact: true })
        .press("Enter", { noWaitAfter: true });
      const request = await attempted;
      expect(request.method()).toBe("POST");
      expect(request.url() === new URL(path, smoke.baseURL).href).toBe(true);
      const referer = request.headers()["referer"] ?? "";
      expect(
        [request.url(), referer].some(
          (url) =>
            /password=|phone=|firstName=/i.test(url) ||
            url.includes(identity.email) ||
            url.includes(encodeURIComponent(identity.email)) ||
            url.includes(identity.password),
        ),
      ).toBe(false);
      const body = new URLSearchParams(request.postData() ?? "");
      expect(
        body.get("email") === identity.email && body.get("password") === identity.password,
      ).toBe(true);
    });
  } finally {
    releaseScripts();
  }
});

test("full-page sign-in replaces the focused generic summary after repeated failures with separate aliases", async ({
  page,
  smoke,
}) => {
  const locale = "en";
  const identities = [smoke.identity("full-failure-one"), smoke.identity("full-failure-two")];
  await test.step("Visit the canonical full-page form with no intercepted dialog", async () => {
    await page.goto(`/${locale}/account/login`);
    await waitForShop(page, locale);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  });
  const form = page.getByRole("main").locator("form");
  for (const [index, identity] of identities.entries()) {
    await test.step(`Show one generic focused summary for failed attempt ${String(index + 1)} using a distinct synthetic alias`, async () => {
      expect(
        await submitSignInForm(page, form, identity, locale, `${identity.password}-wrong`),
      ).toBe(401);
      const error = form.getByText(message(locale, "account.login.invalid"), { exact: true });
      await expect(error).toHaveCount(1);
      await expect(form.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(1);
      await expect(
        form
          .locator('div[tabindex="-1"]')
          .filter({ hasText: message(locale, "account.login.invalid") }),
      ).toBeFocused();
      await expect(form.locator('[aria-invalid="true"]')).toHaveCount(0);
      await expect(
        form.getByLabel(message(locale, "account.field.password"), { exact: true }),
      ).toHaveValue("");
      expect(
        (await form
          .getByLabel(message(locale, "account.field.email"), { exact: true })
          .inputValue()) === identity.email,
      ).toBe(true);
      await expect(
        form.getByRole("button", { name: message(locale, "account.login.submit"), exact: true }),
      ).toBeEnabled();
      await expect(page).toHaveURL(new RegExp(`/${locale}/account/login$`));
    });
  }
});
