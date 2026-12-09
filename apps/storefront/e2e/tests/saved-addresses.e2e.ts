import type { Page } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import {
  fillContactDetails,
  openCheckoutSection,
  orderNumberOnPage,
  waitForHydration,
} from "../support/flows.ts";
import { returnFromProvider, stubProviderPages } from "../support/payment-pages.ts";

const PASSWORD = "a long e2e password 123";
const STREET = "12 Example Street";
const SECOND_STREET = "34 Example Avenue";
const PICKUP = "Parcel locker 2: Fake locker 2, Kyiv";
const BRANCH = "Branch 1: Fake branch 1, Kyiv";

test.afterEach(async ({ admin }) => {
  await admin.deactivateShippingMethods();
});

function saveCheckbox(page: Page) {
  return page.getByRole("checkbox", { name: "Save this address to my account for future orders" });
}

function choices(page: Page) {
  return page.getByRole("group", { name: "Saved addresses", exact: true });
}

async function startCheckout(page: Page) {
  await page.goto("/en/checkout");
  await fillContactDetails(page, {});
  await openCheckoutSection(page, "Delivery");
}

async function place(page: Page): Promise<Record<string, unknown>> {
  await page
    .getByRole("region", { name: /^(?:\d+\. )?Delivery$/ })
    .getByRole("button", { name: /^Continue to / })
    .click();
  const posted = page.waitForRequest(
    (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/store/checkout",
  );
  // An online order goes straight to the provider's page (ADR 0032 decision 7); come back to the order from there.
  await stubProviderPages(page);
  await page.getByRole("button", { name: "Place the order" }).click();
  const request = await posted;
  await returnFromProvider(page);
  await expect(page).toHaveURL(/\/en\/account\/orders\/[^#?/]+$/);
  await orderNumberOnPage(page);
  return request.postDataJSON() as Record<string, unknown>;
}

async function fillCourier(page: Page, street: string) {
  await page.getByLabel("City", { exact: true }).fill("Kyiv");
  await page.getByLabel("Street and house number", { exact: true }).fill(street);
}

async function chooseKyiv(page: Page) {
  const city = page.getByRole("combobox", { name: "City", exact: true });
  await city.fill("Kyiv");
  await page.getByRole("option", { name: "Kyiv, Kyiv", exact: true }).click();
}

async function choosePoint(page: Page, label: string) {
  const point = page.getByRole("combobox", { name: "Branch or parcel locker", exact: true });
  if ((await point.inputValue()) !== "") await point.fill("");
  await point.press("ArrowDown");
  await page.getByRole("option", { name: label, exact: true }).click();
  await expect(point).toHaveValue(label);
}

async function openAddresses(page: Page) {
  await page.goto("/en/account");
  await waitForHydration(page);
  await page
    .getByRole("navigation", { name: "Account sections" })
    .getByRole("link", { name: "My addresses", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "My addresses", exact: true, level: 1 }),
  ).toBeVisible();
}

function addressRow(page: Page, label: string) {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { name: new RegExp(label), level: 2 }),
    });
}

async function addCourier(page: Page, street: string) {
  await page.getByRole("button", { name: "Add address", exact: true }).click();
  await fillCourier(page, street);
  await page.getByRole("button", { name: "Save address", exact: true }).click();
  await expect(addressRow(page, street)).toBeVisible();
}

test("saves a courier address at checkout and places a second order with it prefilled", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  await admin.createShippingMethod({
    code: `saved_courier_${String(testInfo.retry)}`,
    title: "Courier",
    kind: "address",
    pricing: { type: "flat", amount: 5000 },
  });
  const hoodie = await shopper.variantBySku("demo-hoodie", "DEMO-HOODIE-BLACK-M");
  await shopper.register(uniqueEmail(testInfo, "saved-courier"), PASSWORD);
  await shopper.addToCart(hoodie.id, 1);
  await startCheckout(page);
  await fillCourier(page, STREET);
  await saveCheckbox(page).check();
  expect(await place(page)).toMatchObject({
    saveAddress: true,
    shippingAddress: { city: "Kyiv", line1: STREET },
  });

  await shopper.addToCart(hoodie.id, 1);
  await startCheckout(page);
  await expect(choices(page).getByRole("radio", { name: new RegExp(STREET) })).toBeChecked();
  await expect(page.getByLabel("City", { exact: true })).toHaveValue("Kyiv");
  await expect(page.getByLabel("Street and house number", { exact: true })).toHaveValue(STREET);
  await saveCheckbox(page).uncheck();
  const second = await place(page);
  expect(second).toMatchObject({ shippingAddress: { city: "Kyiv", line1: STREET } });
  expect(second).not.toHaveProperty("saveAddress");
});

test("saves a pickup point at checkout and places a second order with it prefilled", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const methodCode = `saved_pickup_${String(testInfo.retry)}`;
  await admin.createShippingMethod({
    code: methodCode,
    title: "Pickup point",
    kind: "pickup_point",
    providerCode: "fake",
    pricing: { type: "flat", amount: 4500 },
  });
  const hoodie = await shopper.variantBySku("demo-hoodie", "DEMO-HOODIE-BLACK-L");
  await shopper.register(uniqueEmail(testInfo, "saved-pickup"), PASSWORD);
  await shopper.addToCart(hoodie.id, 1);
  await startCheckout(page);
  await chooseKyiv(page);
  await choosePoint(page, PICKUP);
  await saveCheckbox(page).check();
  const shipping = { methodCode, pickupPointRef: "fake-city-kyiv-point-2" };
  expect(await place(page)).toMatchObject({ saveAddress: true, shipping });

  await shopper.addToCart(hoodie.id, 1);
  await startCheckout(page);
  await expect(choices(page).getByRole("radio", { name: /Parcel locker 2/ })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "City", exact: true })).toHaveValue(/Kyiv/);
  await expect(
    page.getByRole("combobox", { name: "Branch or parcel locker", exact: true }),
  ).toHaveValue(PICKUP);
  await saveCheckbox(page).uncheck();
  const second = await place(page);
  expect(second).toMatchObject({ shipping });
  expect(second).not.toHaveProperty("shippingAddress");
});

test("adds and edits a pickup point in My addresses, sets it as default, then deletes it", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  await admin.createShippingMethod({
    code: `book_pickup_${String(testInfo.retry)}`,
    title: "Test carrier",
    kind: "pickup_point",
    providerCode: "fake",
    pricing: { type: "flat", amount: 4500 },
  });
  await shopper.register(uniqueEmail(testInfo, "address-book"), PASSWORD);
  await openAddresses(page);
  await expect(page.getByText("You have no saved addresses yet.", { exact: false })).toBeVisible();
  await addCourier(page, STREET);
  await expect(addressRow(page, STREET).getByText("Default", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Add address", exact: true }).click();
  await page.getByRole("combobox", { name: "Address type" }).selectOption("pickup:fake");
  await chooseKyiv(page);
  await choosePoint(page, BRANCH);
  await page.getByRole("button", { name: "Save address", exact: true }).click();
  const branch = addressRow(page, "Fake branch 1");
  await branch.getByRole("button", { name: "Edit", exact: true }).click();
  await choosePoint(page, PICKUP);
  await page.getByRole("button", { name: "Save address", exact: true }).click();

  const locker = addressRow(page, "Fake locker 2");
  await expect(branch).toHaveCount(0);
  await locker.getByRole("button", { name: "Make default", exact: true }).click();
  await expect(locker.getByText("Default", { exact: true })).toBeVisible();
  await locker.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete this address?" });
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(locker).toHaveCount(0);
  await expect(addressRow(page, STREET).getByText("Default", { exact: true })).toBeVisible();
});

test("moves through saved delivery addresses and New address with arrow keys", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  await admin.createShippingMethod({
    code: `keyboard_courier_${String(testInfo.retry)}`,
    title: "Courier",
    kind: "address",
    pricing: { type: "flat", amount: 5000 },
  });
  await shopper.register(uniqueEmail(testInfo, "address-keys"), PASSWORD);
  await openAddresses(page);
  await addCourier(page, STREET);
  await addCourier(page, SECOND_STREET);
  const hoodie = await shopper.variantBySku("demo-hoodie", "DEMO-HOODIE-BLACK-M");
  await shopper.addToCart(hoodie.id, 1);
  await startCheckout(page);
  const first = choices(page).getByRole("radio", { name: new RegExp(STREET) });
  const second = choices(page).getByRole("radio", { name: new RegExp(SECOND_STREET) });
  const newAddress = choices(page).getByRole("radio", { name: "New address", exact: true });
  const street = page.getByLabel("Street and house number", { exact: true });
  await expect(first).toBeChecked();
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await expect(second).toBeChecked();
  await expect(street).toHaveValue(SECOND_STREET);
  await page.keyboard.press("ArrowDown");
  await expect(newAddress).toBeFocused();
  await expect(newAddress).toBeChecked();
  await expect(street).toHaveValue("");
  await page.keyboard.press("ArrowUp");
  await expect(second).toBeChecked();
  await street.fill("56 Example Lane");
  await expect(newAddress).toBeChecked();
  await expect(street).toHaveValue("56 Example Lane");
});

test("adds a courier destination served outside the checkout fallback without putting anything in the cart", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  await admin.createShippingMethod({
    code: `book_countries_${String(testInfo.retry)}`,
    title: "Test courier",
    kind: "address",
    countryCodes: ["UA", "PL"],
    pricing: { type: "flat", amount: 5000 },
  });
  await shopper.register(uniqueEmail(testInfo, "book-countries"), PASSWORD);
  await openAddresses(page);
  await page.getByRole("button", { name: "Add address", exact: true }).click();
  await page.getByRole("combobox", { name: "Country", exact: true }).selectOption("PL");
  await page.getByLabel("City", { exact: true }).fill("Warszawa");
  await page.getByLabel("Street and house number", { exact: true }).fill(STREET);
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/store/account/addresses",
  );
  await page.getByRole("button", { name: "Save address", exact: true }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    kind: "address",
    address: { countryCode: "PL", city: "Warszawa", line1: STREET },
  });
  await expect(addressRow(page, "Warszawa")).toBeVisible();
});

test("My addresses has the account back link, and on a phone its tab is scrolled into view", async ({
  page,
  shopper,
}, testInfo) => {
  await shopper.register(uniqueEmail(testInfo, "addresses-back"), PASSWORD);
  await openAddresses(page);
  const back = page
    .getByRole("main")
    .getByRole("link", { name: "Back to my account", exact: true });
  await expect(back).toHaveAttribute("href", "/en/account");

  // Storefront UX plan 2026-12-09, Q9: at 375 px the 4th tab starts off screen unless the row scrolls to it.
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [path, name] of [
    ["/en/account/addresses", "My addresses"],
    ["/en/account/data", "Privacy and data"],
  ] as const) {
    await page.goto(path);
    await waitForHydration(page);
    const tab = page
      .getByRole("navigation", { name: "Account sections" })
      .getByRole("link", { name, exact: true });
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(tab).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }
});
