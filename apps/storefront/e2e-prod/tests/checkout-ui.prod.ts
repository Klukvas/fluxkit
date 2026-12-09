import { pressTab } from "../support/keyboard-input.ts";
import {
  activate,
  desktopViewport,
  hasTouch,
  mobileField,
  reachable,
  target44,
} from "../support/mobile.ts";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../support/fixtures.ts";
import {
  chooseAvailableProduct,
  openAvailableProduct,
  addProductToCart,
} from "../support/catalog.ts";
import { completeCheckout, waitForShop } from "../support/journeys.ts";
import { message } from "../support/messages.ts";

async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let index = 0; index < 80; index += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await pressTab(page);
  }
  throw new Error("Keyboard could not reach checkout control in 80 Tab stops.");
}

test("empty checkout offers a safe return to shopping without placement", async ({ page }) => {
  await page.goto("/en/checkout");
  await waitForShop(page, "en");
  await expect(page.getByRole("main")).toContainText(message("en", "checkout.empty.title"));
  await expect(
    page.getByRole("button", { name: message("en", "checkout.submit"), exact: true }),
  ).toHaveCount(0);
});

for (const width of [1280, 390]) {
  test(
    `checkout keyboard validation and accordion preserve contact at ${String(width)}px without an order`,
    { tag: width === 390 ? ["@mobile"] : [] },
    async ({ page, smoke }) => {
      const locale = "en";
      const identity = smoke.guestIdentity(`checkout-ui-${String(width)}`);
      await desktopViewport(page, { width, height: 800 });
      const selected = await openAvailableProduct(page, smoke.api, { locale });
      await addProductToCart(page, selected, locale);
      await page.goto(`/${locale}/checkout`);
      await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
      const contact = page.locator("#checkout-section-contact-header");
      if (await hasTouch(page)) {
        const next = page.getByRole("button", {
          name: message(locale, "checkout.section.continue.delivery"),
          exact: true,
        });
        await target44(next);
        await reachable(next);
        await activate(next);
        const email = page.getByLabel(message(locale, "checkout.field.email"), { exact: true });
        await expect(email).toHaveAttribute("aria-invalid", "true");
        await mobileField(email, "email");
        await mobileField(
          page.getByLabel(message(locale, "checkout.field.phone"), { exact: true }),
          "tel",
        );
        await completeCheckout(page, smoke, identity, locale);
        const submit = page.getByRole("button", {
          name: message(locale, "checkout.submit"),
          exact: true,
        });
        await target44(submit);
        await reachable(submit);
        await activate(contact);
        await expect(email).toHaveValue(identity.email);
        await expect(contact).toHaveAttribute("aria-expanded", "true");
        expect(smoke.ledger.checkouts).toHaveLength(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        ).toBe(true);
        return;
      }
      const delivery = page.locator("#checkout-section-delivery-header");
      await expect(contact).toHaveAttribute("aria-expanded", "true");
      await expect(delivery).toHaveAttribute("aria-disabled", "true");
      await tabTo(page, delivery);
      await page.keyboard.press("Enter");
      await expect(contact).toHaveAttribute("aria-expanded", "true");
      const next = page.getByRole("button", {
        name: message(locale, "checkout.section.continue.delivery"),
        exact: true,
      });
      await tabTo(page, next);
      await page.keyboard.press("Enter");
      const email = page.getByLabel(message(locale, "checkout.field.email"), { exact: true });
      await expect(email).toBeFocused();
      await expect(email).toHaveAttribute("aria-invalid", "true");
      await expect(page.getByRole("main").getByRole("alert")).toHaveCount(1);
      await completeCheckout(page, smoke, identity, locale);
      await tabTo(page, contact);
      await page.keyboard.press("Enter");
      await expect(contact).toHaveAttribute("aria-expanded", "true");
      await expect(email).toHaveValue(identity.email);
      await tabTo(
        page,
        page.getByRole("button", {
          name: message(locale, "checkout.section.continue.payment"),
          exact: true,
        }),
      );
      await page.keyboard.press("Space");
      await expect(page.locator("#checkout-section-payment-header")).toBeFocused();
      const submit = page.getByRole("button", {
        name: message(locale, "checkout.submit"),
        exact: true,
      });
      await tabTo(page, submit);
      await expect(submit).toBeFocused();
      await expect(submit).toBeEnabled();
      await test.step("Submit incomplete contact and delivery, then follow error links without losing earlier errors", async () => {
        await delivery.click();
        const field = page
          .locator("#checkout-section-delivery-content input[required]")
          .filter({ visible: true })
          .last();
        if (await field.count()) {
          const id = await field.getAttribute("id");
          if (!id) throw new Error("Required delivery field has no error-link target.");
          await field.fill("");
          await contact.click();
          const firstName = page.getByLabel(message(locale, "checkout.field.firstName"), {
            exact: true,
          });
          await firstName.fill("");
          // Contact edits invalidate payment discovery; native keyboard submit still reveals field errors.
          await submit.focus();
          await page.keyboard.press("Enter");
          await expect(contact).toHaveAttribute("aria-expanded", "true");
          await expect(firstName).toBeFocused();
          const firstNameError = page.locator('a[href="#checkout-firstName"]');
          const deliveryError = page.locator(`a[href="#${id}"]`);
          await expect(firstNameError).toBeVisible();
          await expect(deliveryError).toBeVisible();
          await deliveryError.click();
          await expect(delivery).toHaveAttribute("aria-expanded", "true");
          await expect(field).toBeFocused();
          await page
            .getByRole("button", {
              name: message(locale, "checkout.section.continue.payment"),
              exact: true,
            })
            .click();
          await expect(firstName).toBeFocused();
          await expect(firstNameError).toBeVisible();
          await expect(deliveryError).toBeVisible();
          expect(smoke.ledger.checkouts).toHaveLength(0);
          await completeCheckout(page, smoke, identity, locale);
        } else {
          await contact.click();
          const firstName = page.getByLabel(message(locale, "checkout.field.firstName"), {
            exact: true,
          });
          await firstName.fill("");
          // Contact edits invalidate payment discovery; native keyboard submit still reveals field errors.
          await submit.focus();
          await page.keyboard.press("Enter");
          await expect(firstName).toBeFocused();
          await expect(page.locator('a[href="#checkout-firstName"]')).toBeVisible();
          await completeCheckout(page, smoke, identity, locale);
        }
      });
      await test.step("Switch locale and retain the contact draft in this tab only", async () => {
        const banner = page.getByRole("banner");
        const language = banner.getByRole("button", { name: /^(Site language|Мова сайту):/ });
        if (await language.isVisible()) await language.click();
        else await banner.getByRole("button", { name: /^(Menu|Меню)$/ }).click();
        await banner.getByRole("link", { name: "Українська", exact: true }).click();
        await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
        await page.locator("#checkout-section-contact-header").click();
        await expect(
          page.getByLabel(message("uk", "checkout.field.email"), { exact: true }),
        ).toHaveValue(identity.email);
        await expect(
          page.getByLabel(message("uk", "checkout.field.firstName"), { exact: true }),
        ).toHaveValue("QA");
        await expect(
          page.getByLabel(message("uk", "checkout.field.lastName"), { exact: true }),
        ).toHaveValue("Smoke");
        expect(
          (await page.evaluate(() => localStorage.getItem("fluxkit.checkoutDraft"))) === null,
          "Draft never enters localStorage",
        ).toBe(true);
        expect(
          (await page.evaluate(() => sessionStorage.getItem("fluxkit.checkoutDraft"))) !== null,
          "Draft survives locale switch in tab storage",
        ).toBe(true);
      });
      expect(smoke.ledger.checkouts).toHaveLength(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "Checkout fits viewport",
      ).toBe(true);
    },
  );
}

test.describe("checkout before hydration", () => {
  test.use({ javaScriptEnabled: false });
  test("a nonempty cart cannot expose a live checkout form before hydration", async ({
    page,
    smoke,
  }) => {
    const selected = await chooseAvailableProduct(smoke.api, { locale: "en" });
    const added = await smoke.api.fetch("/store/cart/items", {
      method: "POST",
      data: { variantId: selected.variant.id, quantity: 1 },
    });
    expect(added.status()).toBe(200);
    await page.goto("/en/checkout");
    await expect(
      page.getByRole("heading", { level: 1, name: message("en", "checkout.title"), exact: true }),
    ).toBeVisible();
    await expect(page.locator("main form")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: message("en", "checkout.submit"), exact: true }),
    ).toHaveCount(0);
    expect(smoke.ledger.checkouts).toHaveLength(0);
  });
});
