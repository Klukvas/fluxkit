import type { AdminSalesReport } from "@fluxkit/api-client";
import type { Page } from "@playwright/test";
import { SPA } from "../support/env.ts";
import { expect, test, unique } from "../support/fixtures.ts";

const salesPath = "/admin/reports/sales";
const sku = "DEMO-SCREWDRIVER";
const slug = "demo-screwdriver";

function openReports(page: Page) {
  return page
    .getByRole("navigation", { name: "Admin sections", exact: true })
    .getByRole("link", { name: "Reports", exact: true })
    .click();
}

async function readReport(page: Page, action: () => Promise<unknown>): Promise<AdminSalesReport> {
  const [response] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === salesPath),
    action(),
  ]);
  expect(response.status()).toBe(200);
  return (await response.json()) as AdminSalesReport;
}

function metric(page: Page, label: string) {
  return page
    .getByRole("main")
    .locator("dl")
    .filter({ has: page.getByText(label, { exact: true }) })
    .getByRole("definition");
}

function count(value: bigint): string {
  return value.toLocaleString("en-US");
}

function uah(minor: bigint): string {
  return `UAH ${count(minor / 100n)}.${String(minor % 100n).padStart(2, "0")}`;
}

test("owner: paid, unpaid and paid then cancelled orders change the same report on reload", async ({
  page,
  signIn,
  shopper,
  owner,
}, testInfo) => {
  await signIn("owner");
  // Keep the cohort fixed even if the orders straddle midnight. The suite browser uses UTC.
  const now = new Date();
  const day = (offset: number) => {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const query = new URLSearchParams({
    from: day(-1),
    to: day(1),
    interval: "day",
    currency: "UAH",
    timeZone: "UTC",
  });
  const url = `${SPA}/reports?${query.toString()}`;
  const baseline = await readReport(page, () => page.goto(url));
  expect(baseline).toMatchObject({ from: day(-1), to: day(2), timeZone: "UTC", currency: "UAH" });
  const before = baseline.totals;
  const units = BigInt(baseline.topVariants.find((row) => row.sku === sku)?.units ?? "0");

  const u = unique(testInfo);
  const paid = await shopper.placeGuestOrder(`paid-${u}@example.com`, slug, sku);
  await owner.markPaid(await owner.orderIdByNumber(paid.number), `PAID-${u}`, paid.total);
  await shopper.placeGuestOrder(`unpaid-${u}@example.com`, slug, sku);

  // The helper adds one more unit at checkout. Units and paid order count must differ.
  await shopper.addToCart(await shopper.variantIdBySku(slug, sku), 1);
  const cancelled = await shopper.placeGuestOrder(`cancel-${u}@example.com`, slug, sku);
  const cancelledId = await owner.orderIdByNumber(cancelled.number);
  await owner.markPaid(cancelledId, `CANCEL-${u}`, cancelled.total);
  await owner.post(`/admin/orders/${cancelledId}/cancel`, { reason: "Customer request" }, 200);

  await page.reload();
  await expect(page).toHaveURL(url);
  const paidCount = BigInt(before.paidOrders) + 2n;
  const gross =
    BigInt(before.grossPaidAmount) + BigInt(paid.total.amount) + BigInt(cancelled.total.amount);
  const average = (gross + paidCount / 2n) / paidCount;
  await expect(metric(page, "Orders placed")).toHaveText(count(BigInt(before.placedOrders) + 3n));
  await expect(metric(page, "Paid orders")).toHaveText(count(paidCount));
  await expect(metric(page, "Gross paid value before refunds")).toHaveText(uah(gross));
  await expect(metric(page, "Average order value")).toHaveText(uah(average));
  await expect(metric(page, "Cancelled after payment")).toHaveText([
    count(BigInt(before.cancelledAfterPayment) + 1n),
    uah(BigInt(before.cancelledAfterPaymentAmount) + BigInt(cancelled.total.amount)),
  ]);
  const row = page
    .getByRole("table", { name: "Top 10 SKUs by paid units", exact: true })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: sku, exact: true }) });
  await expect(row.getByRole("cell").last()).toHaveText(count(units + 3n));
});

test.describe("report filters in Kyiv", () => {
  test.use({ timezoneId: "Europe/Kyiv" });

  test("owner: keep the URL zone through a rejection and retry until reset", async ({
    page,
    signIn,
    guard,
  }) => {
    await signIn("owner");
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const filters = page.getByRole("form", { name: "Sales report filters", exact: true });
    const reset = filters.getByRole("button", { name: "Reset filters" });
    const reads = () =>
      guard.requests
        .filter(({ url }) => new URL(url).pathname === salesPath)
        .map(({ url }) => new URL(url).searchParams.get("timeZone"));
    const saved = await readReport(page, () => page.goto(`${SPA}/reports?timeZone=Asia%2FKolkata`));
    expect(saved.timeZone).toBe("Asia/Kolkata");
    await expect(page.getByText("Time zone: Asia/Kolkata", { exact: true })).toBeVisible();

    const rejected = "Europe/KYIV";
    const retry = page.getByRole("button", { name: "Try again", exact: true });
    for (const action of [
      () => page.goto(`${SPA}/reports?timeZone=Europe%2FKYIV&interval=month`),
      () => retry.click(),
    ]) {
      const [response] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === salesPath),
        action(),
      ]);
      expect(response.status()).toBe(400);
      await expect(
        page.getByText("This time zone is invalid or unsupported.", { exact: false }),
      ).toBeVisible();
      await expect(page.getByText(`Time zone: ${rejected}`, { exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.get("timeZone")).toBe(rejected);
      await expect(filters).toHaveCount(1);
      await expect(filters.getByLabel("Group by")).toHaveValue("month");
      await expect(retry).toBeVisible();
      await expect(reset).toBeVisible();
    }
    const restored = await readReport(page, () => reset.press("Enter"));
    expect(restored).toMatchObject({ timeZone: zone, interval: "day", currency: "UAH" });
    await expect(filters).toHaveCount(1);
    await expect(reset).toBeFocused();
    await expect(filters.getByLabel("Period")).toHaveValue("30");
    expect(reads()).toEqual(["Asia/Kolkata", rejected, rejected, zone]);
  });

  test("owner: local presets, inclusive dates, grouping, history, focus and invalid range", async ({
    page,
    signIn,
    guard,
  }) => {
    // Already April 1 in Kyiv, still March 31 in UTC.
    await page.clock.setFixedTime(new Date("2026-03-31T21:15:00Z"));
    await signIn("owner");
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const filters = page.getByRole("form", { name: "Sales report filters", exact: true });
    const period = filters.getByLabel("Period", { exact: true });
    const from = filters.getByLabel("From", { exact: true });
    const to = filters.getByLabel("To (inclusive)", { exact: true });
    const group = filters.getByLabel("Group by", { exact: true });
    const applyButton = filters.getByRole("button", { name: "Apply", exact: true });
    const resetButton = filters.getByRole("button", { name: "Reset filters", exact: true });
    const apply = () => applyButton.press("Enter");

    const initial = await readReport(page, () => openReports(page));
    await expect(filters).toHaveCount(1);
    await expect(page.getByText(`Time zone: ${zone}`, { exact: true })).toBeVisible();
    await expect(period).toHaveValue("30");
    expect(initial).toMatchObject({
      from: "2026-03-03",
      to: "2026-04-02",
      interval: "day",
      timeZone: zone,
      currency: "UAH",
    });

    for (const [label, start] of [
      ["Today", "2026-04-01"],
      ["Last 7 days", "2026-03-26"],
      ["Last 30 days", "2026-03-03"],
    ] as const) {
      await period.selectOption({ label });
      const report = await readReport(page, apply);
      await expect(filters).toHaveCount(1);
      await expect(applyButton).toBeFocused();
      expect(report).toMatchObject({
        from: start,
        to: "2026-04-02",
        interval: "day",
        timeZone: zone,
      });
      await expect(from).toHaveValue(start);
      await expect(to).toHaveValue("2026-04-01");
    }
    const dailyUrl = page.url();

    await period.selectOption({ label: "Custom dates" });
    await from.fill("2024-01-31");
    await to.fill("2024-02-29");
    await group.selectOption({ label: "Month" });
    const monthly = await readReport(page, apply);
    await expect(filters).toHaveCount(1);
    await expect(applyButton).toBeFocused();
    expect(monthly).toMatchObject({
      from: "2024-01-31",
      to: "2024-03-01",
      interval: "month",
      timeZone: zone,
    });
    const monthlyUrl = page.url();
    expect(Object.fromEntries(new URL(monthlyUrl).searchParams)).toEqual({
      from: "2024-01-31",
      to: "2024-02-29",
      interval: "month",
      currency: "UAH",
      timeZone: zone,
    });
    const refreshed = await readReport(page, () => page.reload());
    await expect(page).toHaveURL(monthlyUrl);
    await expect(period).toHaveValue("custom");
    await expect(from).toHaveValue("2024-01-31");
    await expect(to).toHaveValue("2024-02-29");
    await expect(group).toHaveValue("month");
    expect(refreshed.buckets).toEqual(monthly.buckets);

    const restored = await readReport(page, () => page.goBack());
    await expect(filters).toHaveCount(1);
    await expect(page).toHaveURL(dailyUrl);
    await expect(period).toHaveValue("30");
    await expect(from).toHaveValue("2026-03-03");
    await expect(to).toHaveValue("2026-04-01");
    await expect(group).toHaveValue("day");
    expect(restored).toMatchObject({ from: initial.from, to: initial.to, interval: "day" });

    await period.selectOption("today");
    await readReport(page, () => page.goForward());
    await expect(filters).toHaveCount(1);
    await expect(page).toHaveURL(monthlyUrl);
    await expect(period).toHaveValue("custom");
    await expect(from).toHaveValue("2024-01-31");
    await expect(to).toHaveValue("2024-02-29");
    await expect(group).toHaveValue("month");

    // Reset from another range, then discard a draft while the URL already has the defaults.
    for (const draft of ["7", "today"]) {
      await period.selectOption(draft);
      await readReport(page, () => resetButton.press("Enter"));
      await expect(filters).toHaveCount(1);
      await expect(resetButton).toBeFocused();
      await expect(page).toHaveURL(dailyUrl);
      await expect(period).toHaveValue("30");
      await expect(from).toHaveValue("2026-03-03");
      await expect(to).toHaveValue("2026-04-01");
      await expect(group).toHaveValue("day");
    }

    const reads = () => guard.requests.filter(({ url }) => new URL(url).pathname === salesPath);
    const before = reads();
    await to.fill("2026-03-02");
    await apply();
    await expect(filters.getByText("Choose an end date on or after the start date.")).toBeVisible();
    await expect(to).toBeFocused();
    await expect(page).toHaveURL(dailyUrl);
    expect(reads()).toEqual(before);
  });
});

test("manager: open sales data in English and switch to Ukrainian", async ({
  page,
  signIn,
  shopper,
  owner,
}, testInfo) => {
  const u = unique(testInfo);
  const order = await shopper.placeGuestOrder(`manager-${u}@example.com`, slug, sku);
  await owner.markPaid(await owner.orderIdByNumber(order.number), `MANAGER-${u}`, order.total);
  await signIn("manager");
  await openReports(page);
  await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Sales trend", exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("table", { name: "Top 10 SKUs by paid units", exact: true })
      .getByRole("rowheader", { name: sku, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Українська", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Звіти" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Динаміка продажів", exact: true })).toBeVisible();
  await expect(metric(page, "Сума оплат до вирахування повернень")).toHaveText(
    /^\d+(?:\s\d{3})*,\d{2}\s(?:₴|грн)$/,
  );
});
