import { type Response } from "@playwright/test";
import type { Order, PaymentMethods, ShippingOptions } from "@fluxkit/api-client";
import { codTest as test, expect } from "../support/admin-fixtures.ts";
import { addProductToCart, openAvailableProduct } from "../support/catalog.ts";
import { message } from "../support/messages.ts";
import { escapeRegex } from "../support/journeys.ts";
import { chooseDirectoryOption } from "../support/keyboard.ts";
import {
  manualCodNotOffered,
  manualCodObservations,
  manualCodUnavailable,
  selectManualCodShipping,
} from "../support/admin-preconditions.ts";
import {
  checkoutExpectation,
  assertPlacedChoice,
  hasNovaPostPickupPoints,
  novaPostCityUnavailable,
  novaPostPointsUnavailable,
  readNovaPostKyiv,
} from "../support/checkout-assertions.ts";

test("admin cancels only its own unpaid manual COD order and the shopper sees cancellation", async ({
  admin,
  shopper,
}) => {
  const { smoke, page } = shopper;
  smoke.diagnostics?.recordPreconditionObservations({
    role: admin.who.role,
    permissionPresent: admin.who.permissions.includes("shipping.manage"),
  });
  test.skip(
    !admin.who.permissions.includes("shipping.manage"),
    "Admin role lacks shipping.manage required to observe manual COD configuration.",
  );
  // The reused exact Kyiv parser expects Ukrainian carrier names; keep the shopper in uk.
  const identity = smoke.guestIdentity("admin-cod");
  const selected = await openAvailableProduct(page, smoke.api, { locale: "uk" });
  await addProductToCart(page, selected, "uk");
  const shipping = await smoke.api.json<ShippingOptions>(
    "/store/shipping/options?country=UA&locale=uk",
  );
  const methods = await admin.get("/admin/shipping/methods?limit=100&offset=0");
  smoke.diagnostics?.recordShippingOffers(manualCodObservations(shipping.options, methods));
  const manual = selectManualCodShipping(shipping.options, methods);
  test.skip(!manual, manualCodUnavailable);
  if (!manual) return;
  let methodsResponse: Response | undefined;
  page.on("response", (response) => {
    if (
      response.request().method() !== "POST" ||
      new URL(response.url()).pathname !== "/store/checkout/payment-methods"
    )
      return;
    const body = response.request().postDataJSON() as { shipping?: { methodCode?: unknown } };
    if (body.shipping?.methodCode === manual.methodCode) methodsResponse = response;
  });
  await page.goto("/uk/checkout");
  await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
  for (const [field, value] of Object.entries({
    email: identity.email,
    phone: identity.phone,
    firstName: identity.firstName,
    lastName: identity.lastName,
  }))
    await page.getByLabel(message("uk", `checkout.field.${field}`), { exact: true }).fill(value);
  await page
    .getByRole("button", { name: message("uk", "checkout.section.continue.delivery"), exact: true })
    .click();
  await page.getByRole("radio", { name: new RegExp(`^${escapeRegex(manual.title)}`) }).check();
  if (manual.kind === "pickup_point") {
    const city = page.getByRole("combobox", {
      name: message("uk", "checkout.shipping.city.label"),
      exact: true,
    });
    const [cities] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === "/store/shipping/providers/nova_post/cities",
      ),
      city.fill("Київ"),
    ]);
    expect(cities.status()).toBe(200);
    const kyiv = readNovaPostKyiv(await cities.json());
    smoke.diagnostics?.recordPreconditionObservations({ selectionPresent: kyiv !== null });
    test.skip(kyiv === null, novaPostCityUnavailable);
    if (!kyiv) return;
    const cityLabel =
      kyiv.region === null
        ? kyiv.name
        : message("uk", "checkout.shipping.city.option", {
            name: kyiv.name,
            region: kyiv.region,
          });
    const [points] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === "/store/shipping/providers/nova_post/pickup-points" &&
          url.searchParams.get("cityRef") === kyiv.ref
        );
      }),
      chooseDirectoryOption(page, city, cityLabel),
    ]);
    expect(points.status()).toBe(200);
    const pointsPresent = hasNovaPostPickupPoints(await points.json());
    smoke.diagnostics?.recordPreconditionObservations({ selectionPresent: pointsPresent });
    test.skip(!pointsPresent, novaPostPointsUnavailable);
    await chooseDirectoryOption(
      page,
      page.getByRole("combobox", {
        name: message("uk", "checkout.shipping.point.label"),
        exact: true,
      }),
    );
  } else {
    await page
      .getByRole("combobox", { name: message("uk", "checkout.field.countryCode"), exact: true })
      .selectOption("UA");
    await page.getByLabel(message("uk", "checkout.field.city"), { exact: true }).fill("Київ");
    await page
      .getByLabel(message("uk", "checkout.field.line1"), { exact: true })
      .fill("QA Smoke, 1");
  }
  const save = page.getByRole("checkbox", {
    name: message("uk", "savedAddresses.saveAtCheckout"),
    exact: true,
  });
  if (await save.isVisible()) await save.uncheck();
  await page
    .getByRole("button", { name: message("uk", "checkout.section.continue.payment"), exact: true })
    .click();
  await expect.poll(() => methodsResponse?.status()).toBe(200);
  if (!methodsResponse) throw new Error("Selected shipping payment discovery was not observed.");
  expect(methodsResponse.status()).toBe(200);
  const paymentMethods = (await methodsResponse.json()) as PaymentMethods;
  smoke.diagnostics?.recordPaymentMethods(paymentMethods);
  const cod = paymentMethods.methods.find((entry) => entry.kind === "cod");
  smoke.diagnostics?.recordPreconditionObservations({ selectionPresent: cod !== undefined });
  test.skip(!cod, manualCodNotOffered);
  if (!cod) return;
  const radio = page.getByRole("radio", { name: message("uk", cod.labelKey), exact: true });
  if (await radio.count()) await radio.check();
  else {
    const select = page.getByRole("button", {
      name: message("uk", "payment.method.select"),
      exact: true,
    });
    if (await select.isVisible()) await select.click();
  }
  const expected = await checkoutExpectation(page, smoke, "uk");
  const order = await smoke.captureCheckout(
    () => page.getByRole("button", { name: message("uk", "checkout.submit"), exact: true }).click(),
    { requiredPaymentMethod: "cod" },
  );
  await assertPlacedChoice(smoke, order, expected);
  expect(
    smoke.ledger.checkouts.find((intent) => intent.id === order.id)?.data["paymentMethod"],
  ).toBe("cod");
  admin.adoptLedger(smoke.ledger);
  const owned = await admin.ownOrder(order.number);
  const manager = await admin.context.newPage();
  await manager.goto(`/admin-ui/orders?q=${order.number}&status=awaiting_payment`);
  await manager
    .getByRole("group", { name: /Interface language|Мова інтерфейсу/ })
    .getByRole("button", { name: "English", exact: true })
    .click();
  const link = manager.getByRole("link", { name: order.number, exact: true });
  await expect(link).toHaveAttribute("href", `/admin-ui/orders/${owned.id}`);
  await link.click();
  await expect(
    manager.getByRole("heading", { level: 1, name: `Order ${order.number}`, exact: true }),
  ).toBeVisible();
  const reason = "QA Smoke: cancel this run's unpaid COD order";
  await admin.arm({ kind: "cancel-cod", order: owned, reason });
  await manager.getByRole("button", { name: "Cancel the order", exact: true }).click();
  const dialog = manager.getByRole("alertdialog", {
    name: `Cancel order ${order.number}`,
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Reason", exact: true }).fill(reason);
  await dialog.getByRole("button", { name: "Cancel the order", exact: true }).click();
  await expect(
    manager.getByText("The order is cancelled. The history below shows the change.", {
      exact: true,
    }),
  ).toBeVisible();
  const shopperOrder = await smoke.api.json<Order>("/store/orders/lookup", {
    method: "POST",
    data: {
      number: order.number,
      accessToken: order.access === "guest" ? order.accessToken : undefined,
    },
  });
  expect(shopperOrder.status).toBe("cancelled");
  expect(shopperOrder.total).toEqual(expected.option.total);
  smoke.ledger.cancelled(order.id);
  // A guest order page keeps its access token in the `#t=` fragment (checkout.prod.ts asserts the same).
  await expect(page).toHaveURL(new RegExp(`/uk/order/${order.number}(?:#t=[^#]*)?$`));
  await page.reload();
  await expect(
    page.getByText(message("uk", "order.status.cancelled"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(message("uk", "order.cod.closed"), { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: message("uk", "order.cancel"), exact: true }),
  ).toHaveCount(0);
});
