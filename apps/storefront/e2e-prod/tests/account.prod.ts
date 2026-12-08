import { activate } from "../support/mobile.ts";
import { test, expect } from "../support/fixtures.ts";
import { addProductToCart, openAvailableProduct } from "../support/catalog.ts";
import {
  cartLines,
  expectCartBadge,
  readCart,
  registerThroughUi,
  signInThroughUi,
  signOutThroughUi,
  waitForShop,
} from "../support/journeys.ts";
import { openSignIn, submitSignInForm } from "../support/account-ui.ts";
import { message } from "../support/messages.ts";

test(
  "@auth register, sign out, reject one wrong password and sign in correctly",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const locale = "uk";
    const identity = smoke.identity("account");
    await test.step("Register a unique smoke account in the UI", async () => {
      await registerThroughUi(page, smoke, identity, locale);
    });
    await test.step("Sign out through the account page", async () => {
      await signOutThroughUi(page, locale);
    });
    await page.goto(`/${locale}/catalog`);
    const signIn = await openSignIn(page, locale);
    await test.step("Show one localized modal error and summary focus for exactly one wrong password", async () => {
      expect(
        await submitSignInForm(page, signIn, identity, locale, `${identity.password}-wrong`),
      ).toBe(401);
      const error = signIn.getByText(message(locale, "account.login.invalid"), { exact: true });
      await expect(error).toHaveCount(1);
      await expect(error).toBeVisible();
      await expect(signIn.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(1);
      await expect(
        signIn
          .locator('div[tabindex="-1"]')
          .filter({ hasText: message(locale, "account.login.invalid") }),
      ).toBeFocused();
      await expect(signIn.locator('[aria-invalid="true"]')).toHaveCount(0);
      await expect(
        signIn.getByLabel(message(locale, "account.field.email"), { exact: true }),
      ).toHaveValue(identity.email);
      await expect(
        signIn.getByLabel(message(locale, "account.field.password"), { exact: true }),
      ).toHaveValue("");
      await expect(
        signIn.getByRole("button", { name: message(locale, "account.login.submit"), exact: true }),
      ).toBeEnabled();
    });
    await test.step("Sign in correctly from the same modal and focus the account heading", async () => {
      expect(await submitSignInForm(page, signIn, identity, locale)).toBe(200);
      await expect(page).toHaveURL(/\/uk\/account$/);
      await expect(signIn).toHaveCount(0);
      await expect(page.getByRole("main")).toContainText(identity.email);
      await expect(page.locator("main h1")).toBeFocused();
      await expect(
        page.getByRole("banner").getByRole("button", {
          name: message(locale, "nav.account.named", { name: identity.firstName }),
          exact: true,
        }),
      ).toBeVisible();
    });
  },
);

test("@email password reset request acknowledges a smoke address without opening a mailbox link", async ({
  page,
  smoke,
}) => {
  const locale = "uk";
  const config = await smoke.api.json<{ emailDelivery: boolean }>("/store/config");
  test.skip(
    !config.emailDelivery,
    "The shop has email delivery disabled; reset requests are unavailable.",
  );
  const identity = smoke.guestIdentity("reset-request");
  await test.step("Submit one reset request for a unique unregistered smoke address", async () => {
    await page.goto(`/${locale}/account/forgot-password`);
    await waitForShop(page, locale);
    await page
      .getByLabel(message(locale, "account.field.email"), { exact: true })
      .fill(identity.email);
    const [response] = await Promise.all([
      page.waitForResponse(
        (answer) =>
          answer.request().method() === "POST" &&
          new URL(answer.url()).pathname === "/store/account/password-reset",
      ),
      activate(
        page.getByRole("button", { name: message(locale, "account.forgot.submit"), exact: true }),
      ),
    ]);
    expect(response.status()).toBe(202);
    await expect(
      page.getByRole("heading", {
        name: message(locale, "account.forgot.sent.title"),
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByText(message(locale, "account.forgot.sent.description"), { exact: true }),
    ).toBeVisible();
  });
});

test("@merge a guest cart persists after reload and merges with the signed-in account cart", async ({
  page,
  smoke,
}) => {
  const locale = "uk";
  const identity = smoke.identity("cart-merge");
  await test.step("Create an isolated account cart with one item", async () => {
    await smoke.register(identity);
    const selected = await openAvailableProduct(page, smoke.api, { locale });
    await addProductToCart(page, selected, locale);
    await expectCartBadge(page, 1, locale);
    await signOutThroughUi(page, locale);
  });
  await test.step("Create a one-item guest cart and reload it", async () => {
    const selected = await openAvailableProduct(page, smoke.api, { locale });
    await addProductToCart(page, selected, locale);
    await page.goto(`/${locale}/cart`);
    await page.reload();
    await expectCartBadge(page, 1, locale);
    await expect(cartLines(page, locale).locator(":scope > li")).toHaveCount(1);
    await expect(cartLines(page, locale).getByRole("spinbutton")).toHaveValue("1");
  });
  await test.step("Sign in and verify the same variant quantities are added once", async () => {
    expect(await signInThroughUi(page, identity, locale)).toBe(200);
    await expect(page).toHaveURL(/\/uk\/account$/);
    await expectCartBadge(page, 2, locale);
    await page.goto(`/${locale}/cart`);
    await expect(cartLines(page, locale).locator(":scope > li")).toHaveCount(1);
    await expect(cartLines(page, locale).getByRole("spinbutton")).toHaveValue("2");
    const cart = await readCart(smoke, locale);
    expect(cart.lines).toHaveLength(1);
    expect(cart.itemCount).toBe(2);
    await page.reload();
    await expectCartBadge(page, 2, locale);
    await expect(cartLines(page, locale).getByRole("spinbutton")).toHaveValue("2");
  });
});
