import { activate } from "../support/mobile.ts";
import { randomBytes } from "node:crypto";
import { test, expect } from "../support/fixtures.ts";
import {
  expectAccountNavigation,
  exerciseAddressBook,
  exerciseProfilePhone,
  rotateThroughUi,
} from "../support/account-ui-profile.ts";
import { message } from "../support/messages.ts";
import { waitForAccountOverview, waitForShop } from "../support/journeys.ts";
import {
  expectRegistrationNotice,
  exerciseDeletionValidation,
} from "../support/account-ui-privacy.ts";
import { object } from "../support/ledger.ts";

test(
  "one synthetic account edits its profile, rotates its password, manages addresses and exports data",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    test.setTimeout(180_000);
    const locale = "en";
    const identity = smoke.identity("account-maintenance");
    await test.step("Register the one account used by every maintenance operation", async () => {
      await page.goto(`/${locale}/account/register`);
      await waitForShop(page, locale);
      await expectRegistrationNotice(page, locale);
      await page
        .getByLabel(message(locale, "account.field.email"), { exact: true })
        .fill(identity.email);
      await page
        .getByLabel(message(locale, "account.field.password"), { exact: true })
        .fill(identity.password);
      const [registered] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/store/account/register",
        ),
        activate(
          page.getByRole("button", {
            name: message(locale, "account.register.submit"),
            exact: true,
          }),
        ),
      ]);
      expect(registered.status()).toBe(201);
      await waitForAccountOverview(page, locale);
      const initial = await smoke.api.json<{
        customer: { firstName: string | null; lastName: string | null; phone: string | null };
      }>("/store/account/me");
      expect(
        initial.customer.firstName === null &&
          initial.customer.lastName === null &&
          initial.customer.phone === null,
      ).toBe(true);
    });
    await test.step("Validate phone input, caret and normalization and save synthetic contact", async () => {
      await exerciseProfilePhone(page, smoke, identity, locale);
    });
    await test.step("Rotate the session credential and restore the original password", async () => {
      const rotated = await rotateThroughUi(
        page,
        smoke,
        identity,
        `Qa!${randomBytes(24).toString("base64url")}`,
        locale,
      );
      await rotateThroughUi(page, smoke, rotated, identity.password, locale);
    });
    await test.step("Add two courier addresses, edit, change default and delete both", async () => {
      await exerciseAddressBook(page, smoke, identity, locale);
    });
    await test.step("Validate deletion locally and read one UI export response without saving a download", async () => {
      await page.goto(`/${locale}/account`);
      await activate(
        page
          .getByRole("navigation", { name: message(locale, "nav.account.sections"), exact: true })
          .getByRole("link", { name: message(locale, "nav.account.privacy"), exact: true }),
      );
      await expect(page).toHaveURL(new RegExp(`/${locale}/account/data$`));
      await expectAccountNavigation(page, locale, "nav.account.privacy");
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: message(locale, "account.data.title"),
          exact: true,
        }),
      ).toBeVisible();
      const deleteAttempts =
        await test.step("Refuse missing password and wrong delete confirmation without an API write", () =>
          exerciseDeletionValidation(page, smoke.baseURL, identity, locale));
      let exportRequests = 0;
      page.on("request", (request) => {
        if (
          request.method() === "GET" &&
          new URL(request.url()).pathname === "/store/account/data-export"
        )
          exportRequests += 1;
      });
      let releaseExport: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        releaseExport = resolve;
      });
      const exportURL = new URL("/store/account/data-export", smoke.baseURL).href;
      await page.route(exportURL, async (route) => {
        await gate;
        await route.fallback();
      });
      const button = page.getByRole("button", {
        name: message(locale, "account.data.export.button"),
        exact: true,
      });
      await expect(button).toBeEnabled();
      const [response, download] = await Promise.all([
        page.waitForResponse(
          (answer) => answer.request().method() === "GET" && answer.url() === exportURL,
        ),
        page.waitForEvent("download"),
        (async () => {
          try {
            await activate(button);
            const pending = page.getByRole("button", {
              name: message(locale, "account.data.export.pending"),
              exact: true,
            });
            await expect(pending).toBeDisabled();
            await expect(pending).toHaveAttribute("aria-busy", "true");
          } finally {
            releaseExport();
          }
        })(),
      ]);
      expect(exportRequests, "The export click makes exactly one guarded read").toBe(1);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("application/json");
      expect(response.headers()["content-disposition"]).toMatch(
        /^attachment; filename="[^"/]+\.json"$/,
      );
      expect(response.headers()["cache-control"]).toContain("no-store");
      const data = object(await response.json());
      expect(data["format"]).toBe("fluxkit.personal-data-export/v1");
      expect(object(data["subject"])["kind"]).toBe("customer");
      expect(
        typeof data["generatedAt"] === "string" && Number.isFinite(Date.parse(data["generatedAt"])),
      ).toBe(true);
      for (const section of ["orders", "mail", "sessions", "emailSuppressions", "processors"])
        expect(Array.isArray(data[section])).toBe(true);
      const customer = object(data["account"]);
      expect(customer["email"] === identity.email).toBe(true);
      expect(customer["phone"] === identity.phone).toBe(true);
      expect(Array.isArray(data["addresses"])).toBe(true);
      expect(Array.isArray(data["addresses"]) && data["addresses"].length === 0).toBe(true);
      expect(JSON.stringify(data).includes(identity.password)).toBe(false);
      expect(/passwordHash|tokenHash|requestFingerprint/i.test(JSON.stringify(data))).toBe(false);
      const filename = download.suggestedFilename();
      expect(filename).toMatch(/^personal-data-\d{4}-\d{2}-\d{2}\.json$/);
      const status = page
        .locator('div[role="status"][tabindex="-1"]')
        .filter({ hasText: message(locale, "account.data.export.done", { file: filename }) });
      await expect(status).toBeVisible();
      await expect(status).toContainText(message(locale, "account.data.export.care"));
      await expect(status).toBeFocused();
      await expect(button).toBeEnabled();
      expect(deleteAttempts(), "No invalid deletion was sent during the privacy journey").toBe(0);
      expect((await smoke.api.get("/store/account/me")).status()).toBe(200);
    });
  },
);
