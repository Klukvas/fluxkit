import type { Locator, Page, PlaywrightWorkerArgs } from "@playwright/test";
import { StoreApi, type AdminApi, type PlacedOrder } from "../support/api.ts";
import { startCodApi } from "../support/cod-api.ts";
import { endOpenShipmentsOf } from "../support/cod-db.ts";
import { SPA } from "../support/env.ts";
import { expect, test, unique } from "../support/fixtures.ts";

/*
 * Cash on delivery in the admin (ADR 0063, PR3a step 7b), in English, as the manager, on the test-only `fake` carrier (it
 * collects COD in UAH and echoes the amount it was asked to collect; no network). The orders are PLACED with COD through a
 * second API that has `PAYMENT_COD_ENABLED` on (`support/cod-api.ts`); the suite's own API, which the browser uses, keeps COD
 * off: dispatch, payout and closure never read the switch. Covered: the COD label from `awaiting_payment`, dispatch, a
 * partial payout refused and raised for attention (also in the shop-wide list), the full payout settling the order, the item
 * resolved with a note; a second order dispatched, then closed as returned with the carrier's confirmation (the fake carrier's
 * tracking is driven only inside its own process, so "the carrier reports the return" is the operator's evidence here; the
 * tracked `returning` path is covered by the API specs) and cancelled without any restock control.
 */

const SCREWDRIVER = { slug: "demo-screwdriver", sku: "DEMO-SCREWDRIVER", price: 18_900 } as const;
const DELIVERY_PRICE = 5000;
const TOTAL = SCREWDRIVER.price + DELIVERY_PRICE;
const TOTAL_TEXT = "239.00";
const PARCEL = { weightGrams: 800, lengthMm: 300, widthMm: 100, heightMm: 50 } as const;

/**
 * A guest COD order for one screwdriver with a new COD courier of the fake carrier: placed through a second API with COD on
 * (`support/cod-api.ts`), which is stopped again at once; everything after it runs on the suite's own API (COD off).
 */
async function placeCodOrder(
  owner: AdminApi,
  playwright: PlaywrightWorkerArgs["playwright"],
  u: string,
  email: string,
  codMode: "carrier" | "manual" = "carrier",
): Promise<PlacedOrder> {
  const methodCode = `cod_${u}`;
  await owner.createShippingMethod({
    code: methodCode,
    title: { uk: `Кур'єр з оплатою при отриманні ${u}`, en: `COD courier ${u}` },
    kind: "address",
    providerCode: "fake",
    pricing: { type: "flat", amount: DELIVERY_PRICE },
    countryCodes: ["UA"],
    codEnabled: true,
    codMode,
    isActive: true,
  });
  const codApi = await startCodApi();
  try {
    const context = await playwright.request.newContext({ baseURL: codApi.origin });
    try {
      const placed = await new StoreApi(context).placeGuestOrderWithShipping(
        email,
        SCREWDRIVER.slug,
        SCREWDRIVER.sku,
        methodCode,
        "cod",
      );
      expect(placed.total).toEqual({ amount: TOTAL, currency: "UAH" });
      return placed;
    } finally {
      await context.dispose();
    }
  } finally {
    await codApi.stop();
  }
}

async function openOrder(page: Page, orderId: string, number: string): Promise<Locator> {
  await page.goto(`${SPA}/orders/${orderId}`);
  await expect(page.getByRole("heading", { level: 1, name: `Order ${number}` })).toBeVisible();
  return page.getByRole("main");
}

/** The COD label through the order screen: the fake carrier creates the waybill and confirms the total. */
async function prepareCodLabel(page: Page, main: Locator): Promise<void> {
  const delivery = main.getByRole("region", { name: "Delivery and shipments" });
  await expect(delivery.getByText("Prepare a cash-on-delivery label")).toBeVisible();
  await expect(
    delivery.getByText(/^The carrier will collect .+ \(the order total\)/),
  ).toContainText(TOTAL_TEXT);
  await delivery.getByRole("textbox", { name: "Weight, g" }).fill(String(PARCEL.weightGrams));
  await delivery.getByRole("textbox", { name: "Length, mm" }).fill(String(PARCEL.lengthMm));
  await delivery.getByRole("textbox", { name: "Width, mm" }).fill(String(PARCEL.widthMm));
  await delivery.getByRole("textbox", { name: "Height, mm" }).fill(String(PARCEL.heightMm));
  await delivery.getByRole("textbox", { name: "Description of the goods" }).fill("Screwdriver");
  const created = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith("/shipments"),
  );
  await delivery.getByRole("button", { name: "Create the waybill" }).click();
  expect((await created).status()).toBe(201);
  await expect(delivery.getByText(/The waybill FAKE\d+ was created\./)).toBeVisible();
  const card = delivery.getByRole("article", { name: /Waybill FAKE\d+/ });
  await expect(card).toContainText("Cash on delivery to collect");
  await expect(card).toContainText("Confirmed by the carrier");
  await expect(card).not.toContainText("Not confirmed");
}

/** Dispatch through the API (setup of the closure scenario; the UI dispatch is covered by the first scenario). */
async function dispatchThroughApi(owner: AdminApi, orderId: string): Promise<void> {
  await owner.post(
    `/admin/orders/${orderId}/shipments`,
    { ...PARCEL, description: "Screwdriver" },
    201,
  );
  await owner.post(`/admin/orders/${orderId}/mark-fulfilled`, {}, 200);
  expect(await owner.orderStatus(orderId)).toBe("fulfilled_unpaid");
}

test.describe("cash on delivery", () => {
  /** The orders of the running test, whose waybills `afterEach` ends (`support/cod-db.ts`). */
  const ordersOfTest: string[] = [];

  test.afterEach(async ({ owner }) => {
    await owner.deactivateAllShippingMethods();
    await endOpenShipmentsOf(ordersOfTest.splice(0));
  });

  test("manual COD: an open detail page stops offering recording at the deadline", async ({
    page,
    signIn,
    owner,
    playwright,
  }, testInfo) => {
    test.setTimeout(150_000);
    const u = unique(testInfo);
    const placed = await placeCodOrder(
      owner,
      playwright,
      u,
      `e2e-manual-deadline-${u}@example.com`,
      "manual",
    );
    const id = await owner.orderIdByNumber(placed.number);
    ordersOfTest.push(id);
    const { expiresAt } = await owner.get<{ expiresAt: string }>(`/admin/orders/${id}`);
    await signIn("manager");
    await page.clock.install({ time: new Date(Date.parse(expiresAt) - 60_000) });
    const main = await openOrder(page, id, placed.number);
    const form = main.getByRole("region", { name: "Cash on delivery by hand", exact: true });
    const stage = main.getByRole("region", { name: "Cash on delivery", exact: true });
    const instruction = stage.getByText(/^Create the waybill in the carrier's cabinet/);
    await expect(form).toBeVisible();
    await expect(instruction).toBeVisible();
    await page.clock.fastForward(60_000);
    await expect(stage.getByText(/^The dispatch deadline has passed\./)).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(instruction).toHaveCount(0);
    expect(await owner.orderStatus(id)).toBe("awaiting_payment");
    await owner.post(`/admin/orders/${id}/cancel`, { reason: "Test complete" }, 200);
  });

  test("manual COD: record a cabinet waybill, dispatch and settle the payout", async ({
    page,
    signIn,
    owner,
    playwright,
  }, testInfo) => {
    test.setTimeout(150_000);
    const u = unique(testInfo);
    const placed = await placeCodOrder(
      owner,
      playwright,
      u,
      `e2e-manual-cod-${u}@example.com`,
      "manual",
    );
    const orderId = await owner.orderIdByNumber(placed.number);
    ordersOfTest.push(orderId);

    await signIn("manager");
    const main = await openOrder(page, orderId, placed.number);
    const delivery = main.getByRole("region", { name: "Delivery and shipments" });
    const manual = delivery.getByRole("region", { name: "Cash on delivery by hand" });
    await expect(manual).toBeVisible();
    await expect(manual).toContainText(`COD courier ${u}`);
    await expect(manual).toContainText(TOTAL_TEXT);
    await expect(delivery.getByRole("button", { name: "Create the waybill" })).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Dispatch COD order" })).toHaveCount(0);

    const tracking = `MANUAL-${u}`;
    const numberField = manual.getByRole("textbox", { name: "Waybill number" });
    const amount = manual.getByRole("textbox", { name: /COD amount entered in the cabinet/ });
    const save = manual.getByRole("button", { name: "Save waybill" });
    await expect(amount).toHaveValue("");
    await numberField.fill(tracking);
    await amount.fill("200.00");
    const manualResponse = () =>
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && response.url().endsWith("/shipments/manual"),
      );
    const refused = manualResponse();
    await save.click();
    const refusal = await refused;
    expect(refusal.status()).toBe(409);
    expect(await refusal.json()).toMatchObject({ rule: "cod_amount_mismatch" });
    await expect(
      delivery.getByText(/^The entered COD amount must match the order total\./),
    ).toBeVisible();
    await expect(numberField).toHaveValue(tracking);
    await expect(amount).toHaveValue("200.00");
    await expect(delivery.getByRole("article", { name: `Waybill ${tracking}` })).toHaveCount(0);

    await amount.fill(TOTAL_TEXT);
    const recorded = manualResponse();
    await save.click();
    const record = await recorded;
    expect(record.status()).toBe(201);
    expect(record.request().postDataJSON()).toEqual({
      trackingNumber: tracking,
      codAmount: { amount: TOTAL, currency: "UAH" },
    });
    const card = delivery.getByRole("article", { name: `Waybill ${tracking}` });
    await expect(card).toContainText("Made by hand in the carrier's cabinet");
    await expect(card).toContainText("Confirmed by staff");
    await expect(card.getByRole("button", { name: "Print label" })).toHaveCount(0);
    await expect(manual).toHaveCount(0);
    await card.getByRole("button", { name: "Cancel the waybill" }).click();
    const cancel = page.getByRole("alertdialog", { name: `Cancel the waybill ${tracking}?` });
    await expect(cancel).toContainText("Cancel the waybill in the carrier's cabinet first.");
    await cancel.getByRole("button", { name: "Keep the waybill" }).click();
    await expect(cancel).toBeHidden();

    await main.getByRole("button", { name: "Dispatch COD order" }).click();
    const dispatch = page.getByRole("alertdialog", { name: `Dispatch order ${placed.number}` });
    await expect(dispatch).toContainText(tracking);
    await dispatch.getByRole("button", { name: "Dispatch", exact: true }).click();
    await expect(main.getByText("Shipped, awaiting payment").first()).toBeVisible();
    expect(await owner.orderStatus(orderId)).toBe("fulfilled_unpaid");

    await main.getByRole("button", { name: "Confirm COD payout" }).click();
    const settle = page.getByRole("dialog", {
      name: `Confirm the payout of order ${placed.number}`,
    });
    await expect(settle.getByRole("textbox", { name: /Collected from the recipient/ })).toHaveValue(
      TOTAL_TEXT,
    );
    await settle.getByRole("textbox", { name: "Payout reference" }).fill(`MANUAL-PAYOUT-${u}`);
    await settle.getByRole("button", { name: "Confirm payout" }).click();
    await expect(settle).toBeHidden();
    await expect(
      main.getByText(/The payout is recorded and the order is fulfilled\./),
    ).toBeVisible();
    expect(await owner.orderStatus(orderId)).toBe("fulfilled");
  });

  test("COD: label, dispatch, a partial payout raised for attention, the full payout settles, the item resolved", async ({
    page,
    signIn,
    owner,
    playwright,
  }, testInfo) => {
    test.setTimeout(150_000);
    const u = unique(testInfo);
    const placed = await placeCodOrder(owner, playwright, u, `e2e-cod-${u}@example.com`);
    const orderId = await owner.orderIdByNumber(placed.number);
    ordersOfTest.push(orderId);

    await signIn("manager");
    const main = await openOrder(page, orderId, placed.number);
    const summary = main.getByRole("region", { name: "Summary" });
    await expect(summary.getByText("Pay on delivery", { exact: true })).toBeVisible();
    await expect(main.getByText("Awaiting payment").first()).toBeVisible();
    // A COD order is paid by the carrier's payout: no manual mark-paid, no generic fulfil.
    await expect(main.getByRole("button", { name: "Mark paid" })).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Mark fulfilled" })).toHaveCount(0);
    const codPanel = main.getByRole("region", { name: "Cash on delivery" });
    await expect(codPanel).toContainText("Prepare a cash-on-delivery label under Delivery.");
    await expect(codPanel).toContainText(TOTAL_TEXT);

    await prepareCodLabel(page, main);

    // Dispatch: one confirmation, then "Shipped, awaiting payment".
    await main.getByRole("button", { name: "Dispatch COD order" }).click();
    const dispatch = page.getByRole("alertdialog", { name: `Dispatch order ${placed.number}` });
    await expect(dispatch).toContainText(TOTAL_TEXT);
    await dispatch.getByRole("button", { name: "Dispatch", exact: true }).click();
    await expect(main.getByText(/The cash-on-delivery order is dispatched/)).toBeVisible();
    await expect(main.getByText("Shipped, awaiting payment").first()).toBeVisible();
    const history = main.getByRole("table", { name: `Status history of order ${placed.number}` });
    await expect(history).toContainText("Awaiting payment → Shipped, awaiting payment");
    await expect(main.getByRole("button", { name: "Dispatch COD order" })).toHaveCount(0);
    expect(await owner.orderStatus(orderId)).toBe("fulfilled_unpaid");

    // A payout below the total: refused in the dialog, recorded as a partial payout for attention.
    await main.getByRole("button", { name: "Confirm COD payout" }).click();
    const settle = page.getByRole("dialog", {
      name: `Confirm the payout of order ${placed.number}`,
    });
    const gross = settle.getByRole("textbox", { name: /Collected from the recipient/ });
    await expect(gross).toHaveValue(TOTAL_TEXT);
    const reference = settle.getByRole("textbox", { name: "Payout reference" });
    await reference.fill(`PAYOUT-${u}`);
    await gross.fill("200.00");
    await expect(settle.getByText(/This is not the order total\./)).toBeVisible();
    const refused = page.waitForResponse((response) => response.url().endsWith("/cod-settlement"));
    await settle.getByRole("button", { name: "Confirm payout" }).click();
    const refusedAnswer = await refused;
    expect(refusedAnswer.status()).toBe(409);
    expect(refusedAnswer.request().postDataJSON()).toEqual({
      payoutReference: `PAYOUT-${u}`,
      gross: { amount: 20_000, currency: "UAH" },
    });
    await expect(settle.getByText(/The collected amount is not the order total/)).toBeVisible();
    expect(await owner.orderStatus(orderId)).toBe("fulfilled_unpaid");

    // The full payout with the carrier's net: settled.
    await gross.fill(TOTAL_TEXT);
    await settle.getByRole("textbox", { name: /Received after the carrier's fee/ }).fill("234.00");
    const settled = page.waitForResponse((response) => response.url().endsWith("/cod-settlement"));
    await settle.getByRole("button", { name: "Confirm payout" }).click();
    const settledAnswer = await settled;
    expect(settledAnswer.status()).toBe(200);
    expect(settledAnswer.request().postDataJSON()).toEqual({
      payoutReference: `PAYOUT-${u}`,
      gross: { amount: TOTAL, currency: "UAH" },
      net: { amount: 23_400, currency: "UAH" },
    });
    await expect(settle).toBeHidden();
    await expect(
      main.getByText(/The payout is recorded and the order is fulfilled\./),
    ).toBeVisible();
    await expect(history).toContainText("Shipped, awaiting payment → Fulfilled");
    await expect(codPanel).toContainText("Settled: the carrier's payout is recorded.");
    await expect(codPanel).toContainText(`PAYOUT-${u}`);
    await expect(codPanel).toContainText("234.00");
    await expect(main.getByRole("button", { name: "Confirm COD payout" })).toHaveCount(0);
    expect(await owner.orderStatus(orderId)).toBe("fulfilled");

    // The partial payout stays open for a person: on the order and in the shop-wide list.
    const attention = codPanel.getByRole("region", { name: "Needs attention" });
    await expect(attention.getByText("Partial payout", { exact: true })).toBeVisible();
    await expect(attention).toContainText("200.00");
    await page.goto(`${SPA}/orders`);
    const shopWide = page.getByRole("main").getByRole("region", {
      name: "Cash on delivery: needs attention",
    });
    const listed = shopWide.getByRole("row").filter({ hasText: placed.number });
    await expect(listed).toContainText("Partial payout");
    await listed.getByRole("link", { name: `Order ${placed.number}` }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: `Order ${placed.number}` }),
    ).toBeVisible();

    // Resolve it with a note.
    await attention.getByRole("button", { name: "Resolve" }).click();
    const resolve = page.getByRole("dialog", { name: `Resolve an item of order ${placed.number}` });
    const note = `Carrier corrected the report ${u}`;
    await resolve.getByRole("textbox", { name: "What was done" }).fill(note);
    await resolve.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(resolve).toBeHidden();
    await expect(attention).toContainText(note);
    await expect(attention.getByRole("button", { name: "Resolve" })).toHaveCount(0);
    await expect(attention.getByText("Nothing needs attention.")).toHaveCount(0);
    // Gone from the shop-wide list (the API's open items; the page's list follows them).
    const open = await owner.get<{ items: { orderNumber: string }[] }>(
      "/admin/cod-attention?limit=100",
    );
    expect(open.items.filter((item) => item.orderNumber === placed.number)).toEqual([]);
    await page.goto(`${SPA}/orders`);
    await expect(
      page.getByRole("table", { name: "Orders, newest first" }).getByRole("link", {
        name: placed.number,
      }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: `Order ${placed.number}` })).toHaveCount(0);
  });

  test("COD: a dispatched order closed as returned with the carrier's confirmation is cancelled, nothing restocked", async ({
    page,
    signIn,
    owner,
    playwright,
  }, testInfo) => {
    test.setTimeout(150_000);
    const u = unique(testInfo);
    const placed = await placeCodOrder(owner, playwright, u, `e2e-cod-return-${u}@example.com`);
    const orderId = await owner.orderIdByNumber(placed.number);
    ordersOfTest.push(orderId);
    await dispatchThroughApi(owner, orderId);

    await signIn("manager");
    const main = await openOrder(page, orderId, placed.number);
    await expect(main.getByText("Shipped, awaiting payment").first()).toBeVisible();
    // Dispatched: the waybill can no longer be cancelled, only the COD closure (or the payout) applies.
    const delivery = main.getByRole("region", { name: "Delivery and shipments" });
    await expect(delivery.getByRole("button", { name: "Cancel the waybill" })).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Cancel the order" })).toHaveCount(0);

    await main.getByRole("button", { name: "Close COD refusal or return" }).click();
    const close = page.getByRole("alertdialog", {
      name: `Close order ${placed.number} without payment`,
    });
    await expect(
      close.getByRole("heading", { name: "Returned goods: put them back by hand" }),
    ).toBeVisible();
    await close.getByRole("combobox", { name: /What happened to the parcel/ }).selectOption({
      label: "Returned",
    });
    const reason = `Recipient refused the parcel ${u}`;
    await close.getByRole("textbox", { name: /Reason/ }).fill(reason);
    // The waybill does not show the return, so the carrier's confirmation is required: nothing is sent without it.
    const evidence = close.getByRole("textbox", { name: /Carrier's confirmation/ });
    await expect(evidence).toHaveJSProperty("required", true);
    let closures = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/cod-closure")) closures += 1;
    });
    await close.getByRole("button", { name: "Close the order" }).click();
    await expect(evidence).toHaveAttribute("aria-invalid", "true");
    expect(closures).toBe(0);
    const evidenceText = `RETURN-${u}`;
    await evidence.fill(evidenceText);
    const closed = page.waitForResponse((response) => response.url().endsWith("/cod-closure"));
    await close.getByRole("button", { name: "Close the order" }).click();
    const closedAnswer = await closed;
    expect(closedAnswer.status()).toBe(200);
    expect(closedAnswer.request().postDataJSON()).toEqual({
      disposition: "returned",
      reason,
      evidenceReference: evidenceText,
    });
    await expect(close).toBeHidden();
    await expect(
      main.getByText(/The cash-on-delivery order is closed\. Nothing was restocked/),
    ).toBeVisible();

    const history = main.getByRole("table", { name: `Status history of order ${placed.number}` });
    await expect(history).toContainText("Shipped, awaiting payment → Cancelled");
    await expect(history).toContainText(reason);
    const codPanel = main.getByRole("region", { name: "Cash on delivery" });
    await expect(codPanel).toContainText("Closed without payment (refused, returned or lost).");
    await expect(codPanel).toContainText("Returned");
    await expect(codPanel).toContainText(evidenceText);
    // Closed: no further COD action and no restock control anywhere on the order.
    for (const name of [
      "Confirm COD payout",
      "Close COD refusal or return",
      "Dispatch COD order",
    ]) {
      await expect(main.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(main.getByRole("button", { name: /restock/i })).toHaveCount(0);
    expect(await owner.orderStatus(orderId)).toBe("cancelled");
  });
});
