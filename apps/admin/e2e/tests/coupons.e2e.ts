import type { AdminSalesReport } from "@fluxkit/api-client";
import type { Locator, Page } from "@playwright/test";
import { ADMIN_E2E_FEATURES, SPA } from "../support/env.ts";
import { expect, test, unique } from "../support/fixtures.ts";
import { placeOrderWithCode, seedReportOrders } from "../support/coupons.ts";

/**
 * The coupons' admin screens (feature `coupons`, discounts plan 9, 11 and 13 PR 5, ADR 0049 E8) against the real API. The
 * default suite runs without the feature (`FEATURES_ENABLED=` like the template) and checks that the admin shows no promo
 * codes; `ADMIN_E2E_FEATURES=coupons` starts the API with the feature (and its migration) and runs the scenarios. Codes stay
 * reserved for ever, so each scenario makes its own unique codes.
 */

const COUPONS = ADMIN_E2E_FEATURES.includes("coupons");

interface StoredCoupon {
  id: string;
  code: string;
  revision: number;
  active: boolean;
  basisPoints: number | null;
  totalLimit: number | null;
  startsAt: string | null;
  deleted: boolean;
}

function navigation(page: Page): Locator {
  return page.getByRole("navigation", { name: "Admin sections", exact: true });
}

function textbox(scope: Locator, name: string): Locator {
  return scope.getByRole("textbox", { name, exact: true });
}

/** A unique code from the test's marker (letters and digits only, upper case, at most 32). */
function codeOf(prefix: string, u: string): string {
  return `${prefix}${u}`
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 32);
}

test.describe("without the coupons feature (the default suite)", () => {
  test.skip(COUPONS, "runs only without ADMIN_E2E_FEATURES=coupons");

  test("the admin shows no promo codes: the address is not found and the navigation has no entry", async ({
    page,
    signIn,
  }) => {
    await signIn("owner");
    await page.goto(`${SPA}/features/coupons`);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(
      navigation(page).getByRole("link", { name: "Payments to review", exact: true }),
    ).toBeVisible();
    await expect(navigation(page).getByRole("link", { name: "Promo codes" })).toHaveCount(0);
  });
});

test.describe("with the coupons feature (ADMIN_E2E_FEATURES=coupons)", () => {
  test.skip(!COUPONS, "needs the API with FEATURES_ENABLED=coupons (ADMIN_E2E_FEATURES=coupons)");

  test("the manager creates a code (suggested), activates, edits, deactivates and deletes it", async ({
    page,
    signIn,
    owner,
    guard,
  }) => {
    await signIn("manager");
    await navigation(page).getByRole("link", { name: "Promo codes", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Promo codes" })).toBeVisible();
    const main = page.getByRole("main");
    await main.getByRole("link", { name: "New promo code" }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: "New promo code" })).toBeVisible();

    // Nothing is sent without a code and a percent: the first invalid field takes the focus.
    await main.getByRole("button", { name: "Create promo code" }).click();
    await expect(main.getByText("Enter the code, or press “Suggest a code”.")).toBeVisible();
    await expect(textbox(main, "Code")).toBeFocused();

    await main.getByRole("button", { name: "Suggest a code" }).click();
    await expect(textbox(main, "Code")).toHaveValue(/^[A-Z2-7]{16}$/);
    const code = await textbox(main, "Code").inputValue();
    await textbox(main, "Discount, %").fill("12.5");
    await expect(main.getByText("Saved exactly as 1250 hundredths of a percent.")).toBeVisible();
    await main.getByRole("button", { name: "Create promo code" }).click();
    await expect(page.getByText(`Promo code “${code}” created. It is inactive`)).toBeVisible();

    await page.getByRole("link", { name: "Open the promo code" }).click();
    await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
    const id = new URL(page.url()).pathname.split("/").pop() as string;
    expect(await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).toMatchObject({
      code,
      basisPoints: 1250,
      active: false,
    });
    await expect(main.getByText("Inactive: shoppers cannot use the code.")).toBeVisible();

    // Activation is its own explicit action. While it is sent the form is read-only (review m2): the coupon is read again
    // after it and the new revision rebuilds the form, which would drop anything typed meanwhile.
    const couponRoute = `**/admin/coupons/${id}`;
    let releaseActivation: () => void = () => undefined;
    const activationHeld = new Promise<void>((resolve) => {
      releaseActivation = resolve;
    });
    await page.route(couponRoute, async (route) => {
      if (route.request().method() === "PATCH") await activationHeld;
      await route.continue();
    });
    await main.getByRole("button", { name: "Activate", exact: true }).click();
    await expect(textbox(main, "Discount, %")).toHaveAttribute("readonly", "");
    releaseActivation();
    await expect(main.getByText("The promo code is active.")).toBeVisible();
    await expect(textbox(main, "Discount, %")).not.toHaveAttribute("readonly");
    await page.unroute(couponRoute);
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).active).toBe(true);

    // A save whose answer is lost: the coupon is read again (unchanged), the typed value stays and can be saved.
    guard.expectConsoleErrors(/net::ERR_CONNECTION_RESET/);
    await page.route(couponRoute, (route) =>
      route.request().method() === "PATCH" ? route.abort("connectionreset") : route.continue(),
    );
    await textbox(main, "Discount, %").fill("15");
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(main.getByText("The result is unknown")).toBeVisible();
    await expect(textbox(main, "Discount, %")).toHaveValue("15");
    await expect(textbox(main, "Discount, %")).not.toHaveAttribute("readonly");
    await page.unroute(couponRoute);
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).basisPoints).toBe(1250);
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(main.getByText("Saved.", { exact: true })).toBeVisible();
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).basisPoints).toBe(1500);

    // Deactivating asks first; Cancel changes nothing.
    await main.getByRole("button", { name: "Deactivate" }).click();
    const confirm = page.getByRole("alertdialog", { name: `Deactivate “${code}”?` });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).active).toBe(true);
    await main.getByRole("button", { name: "Deactivate" }).click();
    await confirm.getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(main.getByText("The promo code is inactive.")).toBeVisible();
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).active).toBe(false);

    await main.getByRole("button", { name: "Delete promo code" }).click();
    await page
      .getByRole("alertdialog", { name: `Delete “${code}”?` })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(page.getByText("The promo code was deleted.")).toBeVisible();
    expect(await owner.get<StoredCoupon>(`/admin/coupons/${id}`)).toMatchObject({
      deleted: true,
      active: false,
    });

    // A deleted code is listed under its filter and opens read-only.
    await page.goto(`${SPA}/features/coupons`);
    await main.getByLabel("State").selectOption({ label: "Deleted" });
    await expect(page).toHaveURL(/deleted=true/);
    await main.getByRole("link", { name: code, exact: true }).click();
    await expect(main.getByText("Deleted promo code")).toBeVisible();
    for (const name of ["Save changes", "Activate", "Deactivate", "Delete promo code"]) {
      await expect(main.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(textbox(main, "Discount, %")).toHaveAttribute("readonly", "");
  });

  test.describe("in another time zone", () => {
    test.use({ timezoneId: "Europe/Kyiv" });

    test("dates are typed in local time, previewed and sent as UTC", async ({
      page,
      signIn,
      owner,
    }, testInfo) => {
      const code = codeOf("TZ", unique(testInfo));
      await signIn("manager");
      await page.goto(`${SPA}/features/coupons/new`);
      const main = page.getByRole("main");
      await expect(
        main.getByText(/Times are in your time zone \(Europe\/(Kyiv|Kiev), UTC\+0[23]:00\)/),
      ).toBeVisible();
      await textbox(main, "Code").fill(code);
      await textbox(main, "Discount, %").fill("10");
      await main.getByLabel("Start").fill("2030-12-01T10:00");
      await expect(main.getByText("Saved as 2030-12-01 08:00 UTC.")).toBeVisible();
      // Summer time: UTC+3.
      await main.getByLabel("End").fill("2031-07-01T00:30");
      await expect(main.getByText("Saved as 2031-06-30 21:30 UTC.")).toBeVisible();
      await main.getByRole("button", { name: "Create promo code" }).click();
      await page.getByRole("link", { name: "Open the promo code" }).click();
      await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
      const id = new URL(page.url()).pathname.split("/").pop() as string;
      expect(
        await owner.get<StoredCoupon & { endsAt: string }>(`/admin/coupons/${id}`),
      ).toMatchObject({
        startsAt: "2030-12-01T08:00:00.000Z",
        endsAt: "2031-06-30T21:30:00.000Z",
      });
      await expect(main.getByLabel("Start")).toHaveValue("2030-12-01T10:00");
    });
  });

  test("targets are chosen with the catalog pickers: a product by SKU, then its variant, then a category", async ({
    page,
    signIn,
    owner,
  }, testInfo) => {
    const code = codeOf("PICK", unique(testInfo));
    await signIn("manager");
    await page.goto(`${SPA}/features/coupons/new`);
    const main = page.getByRole("main");
    await textbox(main, "Code").fill(code);
    await textbox(main, "Discount, %").fill("5");
    await main.getByLabel("Applies to").selectOption({ label: "Products" });
    // A search the API would refuse is explained and never sent.
    await main.getByRole("searchbox", { name: "Find products" }).fill("screw driver");
    await main.getByRole("button", { name: "Search" }).click();
    await expect(
      main.getByText("Use letters, digits, dots, dashes and underscores only."),
    ).toBeVisible();
    await main.getByRole("searchbox", { name: "Find products" }).fill("DEMO-SCREWDRIVER");
    await main.getByRole("searchbox", { name: "Find products" }).press("Enter");
    await main.getByRole("button", { name: "Add Demo Screwdriver" }).click();
    const chosen = main.getByRole("list", { name: "Chosen" });
    await expect(chosen.getByText("Demo Screwdriver")).toBeVisible();

    // Another scope starts empty: a variant of the same product.
    await main.getByLabel("Applies to").selectOption({ label: "Variants" });
    await expect(main.getByText("Nothing chosen yet.")).toBeVisible();
    await main.getByRole("searchbox", { name: "Find products" }).fill("demo-screwdriver");
    await main.getByRole("button", { name: "Search" }).click();
    await main.getByRole("button", { name: "Show variants" }).click();
    await main.getByRole("button", { name: "Add DEMO-SCREWDRIVER (Demo Screwdriver)" }).click();
    await expect(chosen.getByText("DEMO-SCREWDRIVER (Demo Screwdriver)")).toBeVisible();
    await main.getByRole("button", { name: "Create promo code" }).click();
    await page.getByRole("link", { name: "Open the promo code" }).click();
    await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
    const id = new URL(page.url()).pathname.split("/").pop() as string;
    const stored = await owner.get<{ scope: string; targets: { id: string; removed: boolean }[] }>(
      `/admin/coupons/${id}`,
    );
    expect(stored.scope).toBe("variant");
    expect(stored.targets).toHaveLength(1);
    expect(stored.targets[0]?.removed).toBe(false);

    // A category from the tree replaces the variants (scope change sends the new targets).
    await main.getByLabel("Applies to").selectOption({ label: "Categories" });
    await main.getByRole("button", { name: "Add Tools" }).click();
    await expect(main.getByRole("list", { name: "Chosen" }).getByText("Tools")).toBeVisible();
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(main.getByText("Saved.", { exact: true })).toBeVisible();
    const edited = await owner.get<{ scope: string; targets: unknown[] }>(`/admin/coupons/${id}`);
    expect(edited.scope).toBe("category");
    expect(edited.targets).toHaveLength(1);
  });

  test("a revision conflict keeps the typed input and offers the reload", async ({
    page,
    signIn,
    owner,
  }, testInfo) => {
    const code = codeOf("RC", unique(testInfo));
    const coupon = await owner.post<StoredCoupon>(
      "/admin/coupons",
      { code, type: "percentage", basisPoints: 1000, scope: "order" },
      201,
    );
    await signIn("manager");
    await page.goto(`${SPA}/features/coupons/${coupon.id}`);
    const main = page.getByRole("main");
    await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();

    // Someone else saves meanwhile.
    await owner.patch(`/admin/coupons/${coupon.id}`, { revision: coupon.revision, totalLimit: 50 });

    await textbox(main, "Discount, %").fill("20");
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(main.getByText("This promo code changed after you opened it")).toBeVisible();
    await expect(textbox(main, "Discount, %")).toHaveValue("20");
    expect(await owner.get<StoredCoupon>(`/admin/coupons/${coupon.id}`)).toMatchObject({
      basisPoints: 1000,
      totalLimit: 50,
    });

    await main.getByRole("button", { name: "Reload the promo code (discard my changes)" }).click();
    await expect(textbox(main, "Discount, %")).toHaveValue("10");
    await expect(textbox(main, "Uses in total")).toHaveValue("50");
    await expect(main.getByText("This promo code changed after you opened it")).toHaveCount(0);
    await textbox(main, "Discount, %").fill("20");
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(main.getByText("Saved.", { exact: true })).toBeVisible();
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${coupon.id}`)).basisPoints).toBe(2000);
  });

  test("uses: the limit cannot go below them, the orders are listed, and an order links back to its code", async ({
    page,
    signIn,
    owner,
    apiContext,
  }, testInfo) => {
    const u = unique(testInfo);
    const code = codeOf("USE", u);
    const created = await owner.post<StoredCoupon>(
      "/admin/coupons",
      { code, type: "percentage", basisPoints: 1000, scope: "order" },
      201,
    );
    await owner.patch(`/admin/coupons/${created.id}`, { revision: created.revision, active: true });
    const first = await placeOrderWithCode(
      await apiContext("coupon-shopper-a"),
      `e2e-a-${u}@example.com`,
      code,
    );
    const second = await placeOrderWithCode(
      await apiContext("coupon-shopper-b"),
      `e2e-b-${u}@example.com`,
      code,
    );

    await signIn("manager");
    await page.goto(`${SPA}/features/coupons/${created.id}`);
    const main = page.getByRole("main");
    await expect(main.getByText("Orders: 2")).toBeVisible();
    await expect(main.getByRole("link", { name: first.number })).toBeVisible();
    await expect(main.getByRole("link", { name: second.number })).toBeVisible();

    await textbox(main, "Uses in total").fill("1");
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(
      main.getByText(
        "Lower than the uses counted so far. Choose a higher limit, or leave the field empty.",
      ),
    ).toBeVisible();
    await expect(textbox(main, "Uses in total")).toHaveAttribute("aria-invalid", "true");
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${created.id}`)).totalLimit).toBeNull();

    // The order detail's Discount panel links the definition id to this code (the feature registry's extension point).
    // The store's checkout answer names the order by number; the admin reads its id.
    await page.goto(`${SPA}/orders/${await owner.orderIdByNumber(first.number)}`);
    const link = main.getByRole("link", { name: `Open the promo code: ${created.id}` });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
  });

  test("sales report counts a paid order at its discounted checkout total", async ({
    owner,
    apiContext,
  }, testInfo) => {
    const u = unique(testInfo);
    const code = codeOf("SALES", u);
    const coupon = await owner.post<StoredCoupon>(
      "/admin/coupons",
      { code, type: "percentage", basisPoints: 1000, scope: "order" },
      201,
    );
    await owner.patch(`/admin/coupons/${coupon.id}`, { revision: coupon.revision, active: true });
    const order = await placeOrderWithCode(
      await apiContext("sales-shopper"),
      `sales-${u}@example.com`,
      code,
    );
    const orderId = await owner.orderIdByNumber(order.number);

    // Measure the placement day before and after payment, even if midnight passes meanwhile.
    const { placedAt } = await owner.get<{ placedAt: string }>(`/admin/orders/${orderId}`);
    const date = new Date(placedAt);
    const from = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 1);
    const to = date.toISOString().slice(0, 10);
    const gross = async () => {
      const report = await owner.get<AdminSalesReport>(
        `/admin/reports/sales?from=${from}&to=${to}&interval=day&currency=UAH&timeZone=UTC`,
      );
      return BigInt(report.totals.grossPaidAmount);
    };
    const before = await gross();
    await owner.markPaid(orderId, `COUPON-${u}`, order.total);
    expect({ stored: order.total.amount, grossIncrease: (await gross()) - before }).toEqual({
      stored: 17010, // 10% off the seed screwdriver's 18900 minor units.
      grossIncrease: BigInt(order.total.amount),
    });
  });

  test("a target the catalog no longer has is shown as removed", async ({
    page,
    signIn,
    owner,
  }, testInfo) => {
    const u = unique(testInfo);
    const category = await owner.post<{ id: string }>(
      "/admin/categories",
      { name: { uk: `Акція ${u}`, en: `Sale ${u}` } },
      201,
    );
    const coupon = await owner.post<StoredCoupon>(
      "/admin/coupons",
      {
        code: codeOf("CAT", u),
        type: "percentage",
        basisPoints: 500,
        scope: "category",
        targets: [category.id],
      },
      201,
    );
    await owner.delete(`/admin/categories/${category.id}`);

    await signIn("manager");
    await page.goto(`${SPA}/features/coupons/${coupon.id}`);
    const main = page.getByRole("main");
    const chosen = main.getByRole("list", { name: "Chosen" });
    await expect(chosen.getByText(category.id)).toBeVisible();
    await expect(chosen.getByText("Target removed")).toBeVisible();
    await expect(main.getByText("A removed target is no longer in the catalog")).toBeVisible();
  });

  test("the report shows sums above the safe integer range exactly, refunds apart and unattributed", async ({
    page,
    signIn,
    owner,
  }, testInfo) => {
    const code = codeOf("REPORT", unique(testInfo));
    const coupon = await owner.post<StoredCoupon>(
      "/admin/coupons",
      {
        code,
        type: "fixed",
        scope: "order",
        currencies: [{ currency: "UAH", fixedAmount: 1_000_000_000_000, minimumSubtotal: null }],
      },
      201,
    );
    // 9 100 orders saving 10^12 minor units each and one saving 1: 9100000000000001 in all (above 2^53).
    await seedReportOrders(coupon.id, code, 9100);

    await signIn("manager");
    await page.goto(`${SPA}/features/coupons`);
    await page.getByRole("main").getByRole("link", { name: "Report", exact: true }).click();
    const main = page.getByRole("main");
    await expect(page.getByRole("heading", { level: 1, name: "Promo code report" })).toBeVisible();
    const couponLink = page.getByRole("link", { name: code, exact: true });
    const row = main
      .getByRole("table", {
        name: "Placements, uses and savings by promo code and currency",
        exact: true,
      })
      .getByRole("row")
      .filter({ has: couponLink });
    await expect(row).toContainText("9,101");
    await expect(row).toContainText(/UAH\s91,000,000,000,000\.01/);
    const refunds = main.getByRole("region", {
      name: "Refunds on these orders (not attributed to the discount)",
    });
    await expect(
      refunds.getByText("A refund is an amount of the payment, not of the discount"),
    ).toBeVisible();
    await expect(refunds.getByRole("row").filter({ has: couponLink })).toContainText(/UAH\s5\.00/);
  });

  test("permissions: the viewer (no orders.read) sees no entry and no screen", async ({
    page,
    signIn,
    owner,
  }, testInfo) => {
    const code = codeOf("RO", unique(testInfo));
    const coupon = await owner.post<StoredCoupon>(
      "/admin/coupons",
      { code, type: "percentage", basisPoints: 1000, scope: "order" },
      201,
    );

    await signIn("viewer");
    await expect(navigation(page).getByRole("link", { name: "Products" })).toBeVisible();
    await expect(navigation(page).getByRole("link", { name: "Promo codes" })).toHaveCount(0);
    await page.goto(`${SPA}/features/coupons`);
    await expect(page.getByRole("heading", { level: 1, name: "Not allowed" })).toBeVisible();
    await page.goto(`${SPA}/features/coupons/${coupon.id}`);
    await expect(page.getByRole("heading", { level: 1, name: "Not allowed" })).toBeVisible();
  });

  test("permissions: a reader without discounts.manage gets the read-only view", async ({
    page,
    signIn,
    owner,
  }, testInfo) => {
    const code = codeOf("RO", unique(testInfo));
    const coupon = await owner.post<StoredCoupon>(
      "/admin/coupons",
      { code, type: "percentage", basisPoints: 1000, scope: "order" },
      201,
    );

    // No built-in role reads orders without managing discounts: the session's permission list is narrowed in the browser
    // to see the UI's read-only state (the API would refuse a write anyway; that is covered by the API's own specs).
    await page.route("**/admin/auth/me", async (route) => {
      const response = await route.fetch();
      const me = (await response.json()) as { permissions: string[] };
      await route.fulfill({
        response,
        json: { ...me, permissions: me.permissions.filter((name) => name !== "discounts.manage") },
      });
    });
    await signIn("manager");
    await navigation(page).getByRole("link", { name: "Promo codes", exact: true }).click();
    const main = page.getByRole("main");
    await expect(main.getByRole("link", { name: code, exact: true })).toBeVisible();
    await expect(main.getByRole("link", { name: "New promo code" })).toHaveCount(0);
    await main.getByRole("link", { name: code, exact: true }).click();
    await expect(main.getByText("Your role cannot change promo codes.")).toBeVisible();
    for (const name of ["Save changes", "Activate", "Delete promo code"]) {
      await expect(main.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(textbox(main, "Discount, %")).toHaveAttribute("readonly", "");
    await page.goto(`${SPA}/features/coupons/new`);
    await expect(page.getByRole("heading", { level: 1, name: "Not allowed" })).toBeVisible();
    expect((await owner.get<StoredCoupon>(`/admin/coupons/${coupon.id}`)).revision).toBe(1);
  });
});
