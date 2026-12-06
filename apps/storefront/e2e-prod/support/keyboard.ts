import { pressTab } from "./keyboard-input.ts";
import { activate, hasTouch, desktopViewport } from "./mobile.ts";
import type { Locator, Page, Response } from "@playwright/test";
import type { PaymentMethods, ShippingOptions } from "@fluxkit/api-client";
import { test, expect, type SmokeFixture } from "./fixtures.ts";
import { chooseAvailableProduct } from "./catalog.ts";
import { chooseDelivery, choosePayment, escapeRegex } from "./journeys.ts";
import type { Identity } from "./ledger.ts";
import { message } from "./messages.ts";

export async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await pressTab(page);
  }
  throw new Error("Keyboard could not reach control within 100 Tab stops.");
}

/** Directory answers can arrive after the popup opens and reset its highlighted option. */
export async function chooseDirectoryOption(
  page: Page,
  control: Locator,
  exactName?: string,
): Promise<void> {
  const listId = await control.getAttribute("aria-controls");
  if (!listId) throw new Error("Directory combobox has no controlled listbox.");
  const list = page.locator(`[id="${listId}"]`);
  if (await hasTouch(page)) {
    if ((await control.getAttribute("aria-expanded")) !== "true") await activate(control);
    const option =
      exactName === undefined
        ? list.getByRole("option").first()
        : list.getByRole("option", { name: exactName, exact: true });
    await expect(option).toBeVisible();
    if (exactName !== undefined) await expect(option).toHaveCount(1);
    const text = await option.innerText();
    await activate(option);
    await expect(control).toHaveValue(text);
    await expect(control).toHaveAttribute("aria-expanded", "false");
    return;
  }
  if ((await control.getAttribute("aria-expanded")) !== "true") await control.press("ArrowDown");
  await expect(list.getByRole("option").first()).toBeVisible();
  if (!(await control.getAttribute("aria-activedescendant"))) await control.press("ArrowDown");
  if (exactName !== undefined) {
    await expect(list.getByRole("option", { name: exactName, exact: true })).toHaveCount(1);
    const count = await list.getByRole("option").count();
    for (let index = 0; index < count; index += 1) {
      const active = await control.getAttribute("aria-activedescendant");
      if (active && (await list.locator(`[id="${active}"]`).innerText()) === exactName) break;
      await control.press("ArrowDown");
    }
  }
  await expect(control).toHaveAttribute("aria-activedescendant", /.+/);
  const activeId = await control.getAttribute("aria-activedescendant");
  if (!activeId) throw new Error("Directory result is not highlighted.");
  const highlighted = list.locator(`[id="${activeId}"]`);
  await expect(highlighted).toBeVisible();
  await expect(highlighted).toHaveAttribute("aria-selected", "true");
  const selectedText = await highlighted.innerText();
  if (selectedText.trim() === "") throw new Error("Highlighted directory option has no text.");
  if (exactName !== undefined) expect(selectedText).toBe(exactName);
  await control.press("Enter");
  await expect(control).toHaveValue(selectedText);
  await expect(control).toHaveAttribute("aria-expanded", "false");
}

async function typeInto(page: Page, target: Locator, text: string): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
}

async function chooseRadio(page: Page, radios: Locator, target: Locator): Promise<void> {
  const checkedIndex = await radios.evaluateAll((elements) =>
    elements.findIndex((element) =>
      element instanceof HTMLInputElement
        ? element.checked
        : element.getAttribute("aria-checked") === "true",
    ),
  );
  await tabTo(page, radios.nth(Math.max(0, checkedIndex)));
  for (let index = 0; index < (await radios.count()) + 1; index += 1) {
    if (await target.isChecked()) return;
    await page.keyboard.press("ArrowRight");
  }
  throw new Error("Keyboard could not select available radio choice.");
}

/** One real guest purchase up to final submit, using only keyboard interactions after navigation. */
export async function keyboardCheckout(
  page: Page,
  smoke: SmokeFixture,
  identity: Identity,
): Promise<void> {
  const locale = "uk";
  await test.step("Reach product, cart and checkout using Tab and Enter at mobile width", async () => {
    await desktopViewport(page, { width: 375, height: 812 });
    const selected = await chooseAvailableProduct(smoke.api, { locale });
    await page.goto(`/${locale}/p/${selected.product.slug}`);
    for (const option of selected.product.options) {
      const choice = selected.variant.optionValues.find(
        (entry) => entry.optionCode === option.code,
      );
      const value = option.values.find((entry) => entry.code === choice?.valueCode);
      if (!value) throw new Error("Missing variant option.");
      const group = page.getByRole("group", { name: option.name, exact: true });
      await chooseRadio(
        page,
        group.getByRole("radio"),
        group.getByRole("radio", { name: value.name, exact: true }),
      );
    }
    const add = page
      .locator("[data-product-summary]")
      .getByRole("button", { name: message(locale, "product.addToCart"), exact: true });
    await expect(add).toBeEnabled();
    await tabTo(page, add);
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog").filter({
      has: page.getByRole("heading", {
        name: new RegExp(`^${escapeRegex(message(locale, "cart.title"))}`),
      }),
    });
    await expect(drawer).toBeVisible();
    await tabTo(
      page,
      drawer.getByRole("link", { name: message(locale, "cart.drawer.viewCart"), exact: true }),
    );
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { level: 1, name: message(locale, "cart.title"), exact: true }),
    ).toBeVisible();
    await tabTo(
      page,
      page.getByRole("link", { name: message(locale, "cart.checkout"), exact: true }),
    );
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
  });
  let methods: Response | undefined;
  const observe = (response: Response) => {
    if (new URL(response.url()).pathname === "/store/checkout/payment-methods") methods = response;
  };
  page.on("response", observe);
  try {
    await test.step("Type synthetic contact and advance to delivery with the keyboard", async () => {
      for (const [key, text] of Object.entries({
        email: identity.email,
        phone: identity.phone,
        firstName: identity.firstName,
        lastName: identity.lastName,
      }))
        await typeInto(
          page,
          page.getByLabel(message(locale, `checkout.field.${key}`), { exact: true }),
          text,
        );
      await tabTo(
        page,
        page.getByRole("button", {
          name: message(locale, "checkout.section.continue.delivery"),
          exact: true,
        }),
      );
      await page.keyboard.press("Enter");
      await expect(page.locator("#checkout-section-delivery-header")).toBeFocused();
    });
    await test.step("Select delivery and payment using keyboard controls", async () => {
      const { options } = await smoke.api.json<ShippingOptions>(
        "/store/shipping/options?country=UA&locale=uk",
      );
      const choice = chooseDelivery(options);
      await chooseRadio(
        page,
        page.locator('#checkout-section-delivery-content input[type="radio"]'),
        page.getByRole("radio", { name: new RegExp(`^${escapeRegex(choice.title)}`) }),
      );
      if (choice.kind === "pickup_point") {
        const city = page.getByRole("combobox", {
          name: message(locale, "checkout.shipping.city.label"),
          exact: true,
        });
        await typeInto(page, city, "Київ");
        await chooseDirectoryOption(page, city);
        const point = page.getByRole("combobox", {
          name: message(locale, "checkout.shipping.point.label"),
          exact: true,
        });
        await tabTo(page, point);
        await chooseDirectoryOption(page, point);
      } else if (choice.kind === "address") {
        await typeInto(
          page,
          page.getByLabel(message(locale, "checkout.field.city"), { exact: true }),
          "Київ",
        );
        await typeInto(
          page,
          page.getByLabel(message(locale, "checkout.field.line1"), { exact: true }),
          "QA Smoke, 1",
        );
      }
      await tabTo(
        page,
        page.getByRole("button", {
          name: message(locale, "checkout.section.continue.payment"),
          exact: true,
        }),
      );
      await page.keyboard.press("Space");
      await expect(page.locator("#checkout-section-payment-header")).toBeFocused();
      await expect.poll(() => methods?.status()).toBe(200);
      if (!methods) throw new Error("No payment discovery response.");
      const availableMethods = ((await methods.json()) as PaymentMethods).methods;
      const paymentRadios = page.locator('#checkout-section-payment-content input[type="radio"]');
      if (availableMethods.length > 1) {
        expect(
          await paymentRadios.evaluateAll(
            (elements) =>
              elements.filter((element) => element instanceof HTMLInputElement && element.checked)
                .length,
          ),
          "Fresh multi-method checkout has no selected method",
        ).toBe(0);
        await expect(
          page.getByRole("button", { name: message(locale, "checkout.submit"), exact: true }),
        ).toHaveAttribute("aria-disabled", "true");
        const first = availableMethods[0];
        const second = availableMethods[1];
        if (!first || !second) throw new Error("Missing offered payment methods.");
        await chooseRadio(
          page,
          paymentRadios,
          page.getByRole("radio", { name: message(locale, first.labelKey), exact: true }),
        );
        await chooseRadio(
          page,
          paymentRadios,
          page.getByRole("radio", { name: message(locale, second.labelKey), exact: true }),
        );
        expect(
          await paymentRadios.evaluateAll(
            (elements) =>
              elements.filter((element) => element instanceof HTMLInputElement && element.checked)
                .length,
          ),
          "Exactly one payment radio remains selected",
        ).toBe(1);
      }
      const method = choosePayment(availableMethods);
      const radio = page.getByRole("radio", {
        name: message(locale, method.labelKey),
        exact: true,
      });
      if (await radio.count())
        await chooseRadio(
          page,
          page.locator('#checkout-section-payment-content input[type="radio"]'),
          radio,
        );
      else {
        const select = page.getByRole("button", {
          name: message(locale, "payment.method.select"),
          exact: true,
        });
        if (await select.isVisible()) {
          await tabTo(page, select);
          await page.keyboard.press("Enter");
        }
      }
      await expect(
        page.getByText(
          message(
            locale,
            method.kind === "cod" ? "checkout.payment.noteCod" : "checkout.payment.noteOnline",
          ),
          { exact: true },
        ),
      ).toBeVisible();
      if (method.kind === "cod")
        await expect(
          page.getByText(message(locale, "payment.cod.feeNote"), { exact: true }),
        ).toBeVisible();
      const submit = page.getByRole("button", {
        name: message(locale, "checkout.submit"),
        exact: true,
      });
      await tabTo(page, submit);
      await expect(submit).toBeEnabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "Mobile checkout fits viewport",
      ).toBe(true);
    });
  } finally {
    page.off("response", observe);
  }
}
