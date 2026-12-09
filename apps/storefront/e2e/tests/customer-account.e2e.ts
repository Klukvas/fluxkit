import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import {
  fillCheckoutForm,
  openAccountMenu,
  orderNumberOnPage,
  rowValue,
  waitForHydration,
} from "../support/flows.ts";
import { stubUnavailablePayment } from "../support/payment-pages.ts";

const PASSWORD = "a long e2e password 123";

test("a shopper registers with a guest cart, checks out as a customer and finds the order in the account", async ({
  page,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "customer");

  // A digital product: the cart does not ship, so the checkout asks for no address.
  await page.goto("/en/p/demo-e-book");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("dialog", { name: /^Cart/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: /Cart.*1 item in the cart/ })).toBeVisible();

  // The account icon's menu (2026-11-02): a guest gets "Sign in" and "Create an account".
  await openAccountMenu(page);
  await page.getByRole("link", { name: "Sign in" }).click();
  const signIn = page.getByRole("dialog", { name: "Sign in", exact: true });
  await expect(signIn).toBeVisible();
  await signIn.getByRole("link", { name: "Create an account" }).click();
  const register = page.getByRole("dialog", { name: "Create an account", exact: true });
  await expect(register).toBeVisible();
  await register.getByLabel("Email", { exact: true }).fill(email);
  await register.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await expect(register.locator("input")).toHaveCount(2);
  const registered = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/store/account/register",
  );
  await register.getByRole("button", { name: "Create an account", exact: true }).click();
  const registration = await registered;
  expect(registration.status()).toBe(201);
  expect(
    Object.keys(registration.request().postDataJSON() as Record<string, unknown>).sort(),
  ).toEqual(["email", "password"]);

  // Signed in; the guest cart came along (an empty account cart needs no merge notice).
  await expect(page).toHaveURL(/\/en\/account$/);
  const header = page.getByRole("banner");
  await expect(header.getByRole("button", { name: "My account", exact: true })).toBeVisible();
  await expect(page.getByText("Not given", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("link", { name: /Cart.*1 item in the cart/ })).toBeVisible();
  await expect(page.getByText("Your carts were merged")).toHaveCount(0);

  await page
    .getByRole("navigation", { name: "Account sections" })
    .getByRole("link", { name: "Profile" })
    .click();
  const firstName = page.getByLabel("First name", { exact: true });
  const lastName = page.getByLabel("Last name", { exact: true });
  await expect(firstName).toHaveValue("");
  await expect(lastName).toHaveValue("");
  await firstName.fill("Olena");
  await lastName.fill("Shevchenko");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Your details were saved.")).toBeVisible();
  await expect(header.getByRole("button", { name: "Account: Olena", exact: true })).toBeVisible();

  await page.getByRole("link", { name: /^Cart/ }).first().click();
  await page
    .getByRole("dialog", { name: /^Cart/ })
    .getByRole("link", { name: "View cart", exact: true })
    .click();
  await page.getByRole("link", { name: "Go to checkout", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
  await expect(
    page.getByText("Nothing in your cart needs shipping, so no address is needed."),
  ).toBeVisible();
  await expect(page.getByLabel("City")).toHaveCount(0);
  // The contact fields are prefilled from the account, once.
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(email);
  await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Olena");
  await expect(page.getByLabel("Last name", { exact: true })).toHaveValue("Shevchenko");
  await fillCheckoutForm(page, {});
  // Browser-level refusal keeps the order eligible for the real method-change assertions below.
  await stubUnavailablePayment(page, /\/store\/account\/orders\/[^/]+\/payments$/);
  await page.getByRole("button", { name: "Place the order" }).click();

  // A customer's order lives in the account: no token, no fragment.
  await expect(page).toHaveURL(/\/en\/account\/orders\/[^#?/]+$/);
  const number = await orderNumberOnPage(page);
  await expect(page.locator("#order-payment-message")).toContainText(
    "Online payment is not available",
  );
  await expect(page.getByText("Awaiting payment", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Cart.*0 items in the cart/ })).toBeVisible();

  await expect(rowValue(page.getByRole("main"), "Payment method")).toHaveText(
    "Test payment provider (test only)",
  );
  await page.getByRole("button", { name: "Change payment method", exact: true }).click();
  const methodChanged = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/store/account/orders/${number}/payment-method`,
  );
  await page.getByRole("button", { name: "Use this payment method", exact: true }).click();
  const changed = await methodChanged;
  expect(changed.status()).toBe(200);
  expect(changed.request().postDataJSON()).toEqual({
    paymentMethod: "fake",
    expectedPaymentMethod: "fake",
  });
  await expect(
    page.getByRole("button", { name: "Change payment method", exact: true }),
  ).toBeFocused();

  // The history lists it, newest first, and the link opens the same order.
  await page.getByRole("link", { name: "Back to my orders" }).click();
  await expect(page).toHaveURL(/\/en\/account\/orders$/);
  const orders = page.getByRole("list", { name: "Your orders" });
  await expect(orders.getByRole("listitem")).toHaveCount(1);
  await expect(orders).toContainText("1 item");
  await expect(orders).toContainText("Awaiting payment");
  await orders.getByRole("link", { name: `Order ${number}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Order ${number}` })).toBeVisible();

  // Cancel it with the confirmation step; the history shows the new status.
  await page.getByRole("button", { name: "Cancel the order" }).click();
  await page.getByRole("button", { name: "Yes, cancel the order" }).click();
  await expect(page.getByText("The order is cancelled.")).toBeVisible();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to my orders" }).click();
  await expect(page.getByRole("list", { name: "Your orders" })).toContainText("Cancelled");
});

test("signing in merges the guest cart into the account cart and shows the merge notice once", async ({
  page,
  otherShopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "merge");
  // The account already holds 600 screwdrivers in its cart (set up through the API in another session).
  const screwdriver = await otherShopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await otherShopper.register(email, PASSWORD);
  await otherShopper.addToCart(screwdriver.id, 600);
  await otherShopper.logout();

  // The browser, as a guest, puts 600 of the same product into its own cart.
  await page.goto("/en/p/demo-screwdriver");
  await waitForHydration(page);
  await page.getByLabel("Quantity", { exact: true }).fill("600");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("dialog", { name: /^Cart/ })).toBeVisible();

  await page.goto("/en/account/login");
  await waitForHydration(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account$/);

  // 600 + 600 is more than one line may hold: the quantity is capped and the shopper is told, once.
  const notice = page.getByText("Your carts were merged");
  await expect(notice).toHaveCount(1);
  await expect(
    page.getByText("Some quantities were reduced to the maximum for one item."),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);

  // Gone for good: not on the next page, not after a reload.
  await page.getByRole("link", { name: /^Cart/ }).first().click();
  await page
    .getByRole("dialog", { name: /^Cart/ })
    .getByRole("link", { name: "View cart", exact: true })
    .click();
  await expect(page.getByRole("spinbutton", { name: "Quantity of Demo Screwdriver" })).toHaveValue(
    "999",
  );
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("spinbutton", { name: "Quantity of Demo Screwdriver" })).toHaveValue(
    "999",
  );
  await expect(notice).toHaveCount(0);
});

test("password rotation keeps the customer signed in after reload", async ({
  page,
  otherShopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "rotation");
  await otherShopper.register(email, PASSWORD);
  await page.goto("/en/account/login");
  await waitForHydration(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account$/);
  const before = (await page.context().cookies()).find(
    (cookie) => cookie.name === "fluxkit_customer_session",
  );
  expect(before).toBeDefined();
  await page.goto("/en/account/profile");
  await waitForHydration(page);
  await page.getByLabel("Current password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("New password", { exact: true }).fill("replacement customer password 456");
  await page.getByRole("button", { name: "Change password", exact: true }).click();
  await expect(
    page.getByText("Password changed. Your other devices were signed out."),
  ).toBeVisible();
  const after = (await page.context().cookies()).find(
    (cookie) => cookie.name === "fluxkit_customer_session",
  );
  expect(after?.value).toBeDefined();
  expect(after?.value).not.toBe(before?.value);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your details", exact: true })).toBeVisible();
  expect((await page.request.get("/store/account/me")).status()).toBe(200);
});
