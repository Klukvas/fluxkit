import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/admin-fixtures.ts";
import { tabTo } from "../support/keyboard.ts";
import { pressTab } from "../support/keyboard-input.ts";

const areas = [
  ["home", "/", "authenticated"],
  ["account", "/account", "authenticated"],
  ["products", "/products", "catalog.read"],
  ["attributes", "/catalog/attributes", "catalog.read"],
  ["options", "/catalog/options", "catalog.read"],
  ["productTypes", "/catalog/product-types", "catalog.read"],
  ["brands", "/catalog/brands", "catalog.read"],
  ["categories", "/catalog/categories", "catalog.read"],
  ["search", "/catalog/search", "catalog.read"],
  ["banners", "/storefront/banners", "catalog.read"],
  ["orders", "/orders", "orders.read"],
  ["payments", "/payments", "orders.read"],
  ["customers", "/customers", "customers.read"],
  ["shipping", "/shipping", "shipping.manage"],
  ["email", "/email", "email.manage"],
  ["integrations", "/integrations", "integrations.manage"],
  ["privacy", "/privacy", "privacy.manage"],
  ["auditLog", "/audit", "users.manage"],
  ["users", "/users", "users.manage"],
  ["help", "/help", "authenticated"],
] as const;

function texts(locale: "uk" | "en", file: string): Record<string, string> {
  return JSON.parse(
    readFileSync(
      new URL(`../../../admin/src/messages/${locale}/${file}.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
}
async function pagination(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const next = page.locator('a[rel="next"]');
  if ((await next.count()) && (await next.isEnabled())) {
    const before = page.url();
    await next.click();
    await expect.poll(() => page.url()).not.toBe(before);
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    const previous = page.locator('a[rel="prev"]');
    await expect(previous).toBeEnabled();
    await previous.click();
    await expect(page).toHaveURL(before);
  }
}

for (const locale of ["en", "uk"] as const) {
  for (const [area, path, permission] of areas) {
    test(`admin ${area}: passive localized heading, keyboard, filters and pagination (${locale})`, async ({
      admin,
    }) => {
      admin.diagnostics?.recordPreconditionObservations({
        role: admin.who.role,
        permissionPresent:
          permission === "authenticated" || admin.who.permissions.includes(permission),
      });
      test.skip(
        permission !== "authenticated" && !admin.who.permissions.includes(permission),
        "Admin role lacks this area permission.",
      );
      const page = await admin.context.newPage();
      const query = area === "customers" ? `?q=${encodeURIComponent(admin.qaEmail)}` : "";
      await page.goto(`/admin-ui${path}${query}`);
      // Let the area finish loading first: a re-render while tabbing can move focus, and Enter then
      // activates another control (seen live as a different area's heading).
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      const areaPath = new URL(page.url()).pathname;
      const language = page
        .getByRole("group", { name: /Interface language|Мова інтерфейсу/ })
        .getByRole("button", { name: locale === "en" ? "English" : "Українська", exact: true });
      await tabTo(page, language);
      await expect(language).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(language).toHaveAttribute("aria-pressed", "true");
      expect(new URL(page.url()).pathname).toBe(areaPath);
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: texts(locale, "navigation")[`page.${area}.title`],
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      // Real sequential keyboard navigation, without touching a credential/settings field.
      await pressTab(page);
      expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
      if (area === "orders" || area === "products") {
        const status = page.getByRole("combobox", {
          name: locale === "en" ? "Status" : "Статус",
          exact: true,
        });
        await status.selectOption(area === "orders" ? "awaiting_payment" : "draft");
        const dictionary = texts(locale, area);
        const apply = page.getByRole("button", {
          name: dictionary[`${area === "orders" ? "order" : "products"}.list.apply`],
          exact: true,
        });
        await apply.click();
        await expect(page).toHaveURL(
          new RegExp(`status=${area === "orders" ? "awaiting_payment" : "draft"}`),
        );
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        if (area === "orders") {
          const search = page.getByLabel(
            dictionary["order.list.search"] ?? "Order number or email",
            { exact: true },
          );
          await search.fill(admin.qaEmail);
          await search.press("Enter");
          await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe(admin.qaEmail);
          await expect(
            page.getByRole("table", { name: dictionary["order.list.caption"], exact: true }),
          ).toHaveCount(0);
          await expect(
            page.getByText(dictionary["order.list.noMatchTitle"] ?? "", { exact: true }),
          ).toBeVisible();
        }
      }
      if (area === "privacy") {
        await page.locator("#privacy-filter-status").selectOption({ index: 1 });
        await expect.poll(() => new URL(page.url()).searchParams.has("status")).toBe(true);
      }
      if (area === "payments") {
        const more = page.getByRole("button", {
          name: texts(locale, "payments")["payment.list.loadMore"],
          exact: true,
        });
        if (await more.count()) {
          const rows = page.getByRole("row");
          const before = await rows.count();
          await more.click();
          await expect.poll(() => rows.count()).toBeGreaterThan(before);
        }
      }
      await pagination(page);
      if (area === "integrations") {
        // The list renders presence badges; secret-entry dialogs are never opened.
        await expect(
          page.getByText(texts(locale, "integrations")["intg.inactive.title"] ?? "", {
            exact: true,
          }),
        ).toBeVisible();
        expect(
          await page
            .locator(
              'input[type="password"][value]:not([value=""]), #intg-secret-value, #intg-secret-password, input[type="hidden"][name*="secret"]',
            )
            .count(),
        ).toBe(0);
      }
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
    });
  }
}

test("admin shell: collapse, route link keyboard activation and deep-link reload", async ({
  admin,
}) => {
  const page = await admin.context.newPage();
  await page.goto("/admin-ui/help");
  const collapse = page.getByRole("button", {
    name: /Collapse panel|Згорнути панель/,
    exact: true,
  });
  if (await collapse.count()) {
    await tabTo(page, collapse);
    await page.keyboard.press("Space");
    await expect(
      page.getByRole("button", { name: /Expand panel|Розгорнути панель/, exact: true }),
    ).toBeFocused();
  }
  const help = page.getByRole("navigation").getByRole("link", { name: /^(Help|Довідка)$/ });
  await tabTo(page, help);
  await page.keyboard.press("Enter");
  await expect(help).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

for (const locale of ["en", "uk"] as const) {
  for (const feature of ["blog", "coupons"] as const) {
    test(`admin optional ${feature}: visible localized list, filters and pagination (${locale})`, async ({
      admin,
    }) => {
      const page = await admin.context.newPage();
      await page.goto("/admin-ui/help");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      const link = page.locator(`nav a[href="/admin-ui/features/${feature}"]:visible`);
      const optionalAreaCount = await link.count();
      admin.diagnostics?.recordPreconditionObservations({
        role: admin.who.role,
        optionalAreaPresent: optionalAreaCount > 0,
      });
      test.skip(optionalAreaCount === 0, "Optional admin area is not enabled for this role.");
      await tabTo(page, link);
      await page.keyboard.press("Enter");
      await page
        .getByRole("group", { name: /Interface language|Мова інтерфейсу/ })
        .getByRole("button", { name: locale === "en" ? "English" : "Українська", exact: true })
        .click();
      const messages = JSON.parse(
        readFileSync(
          new URL(
            `../../../admin/src/features/${feature}/messages/${locale}.json`,
            import.meta.url,
          ),
          "utf8",
        ),
      ) as Record<string, string>;
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: messages[`features.${feature}.page.list.title`],
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      const status = page.locator(
        feature === "blog" ? 'select[name="status"]' : 'select[name="active"]',
      );
      if (await status.count()) {
        const before = page.url();
        await status.selectOption({ index: 1 });
        await expect.poll(() => page.url()).not.toBe(before);
      }
      await pagination(page);
    });
  }
}
