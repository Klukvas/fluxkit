import type { Page } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { DEFAULT_DETAILS, fillContactDetails, openCheckoutSection } from "../support/flows.ts";

test.afterEach(async ({ admin }) => {
  await admin.deactivateShippingMethods();
});

async function fillUkrainianContact(page: Page, email: string): Promise<void> {
  await openCheckoutSection(page, "Контактні дані");
  await page.getByLabel("Електронна пошта", { exact: true }).fill(email);
  await page.getByLabel("Телефон", { exact: true }).fill(DEFAULT_DETAILS.phone);
  await page.getByLabel("Ім’я", { exact: true }).fill(DEFAULT_DETAILS.firstName);
  await page.getByLabel("Прізвище", { exact: true }).fill(DEFAULT_DETAILS.lastName);
  await page.getByRole("button", { name: "Перейти до доставки" }).click();
}

const scenarios = [
  {
    locale: "en",
    delivery: "Delivery",
    group: "Popular cities",
    chips: ["Kyiv", "Lviv", "Odesa"],
    city: "City",
    pickedCity: "Kyiv, Kyiv",
    point: "Branch or parcel locker",
    points: ["Branch 1: Fake branch 1, Kyiv", "Parcel locker 2: Fake locker 2, Kyiv"],
  },
  {
    locale: "uk",
    delivery: "Доставка",
    group: "Популярні міста",
    chips: ["Київ", "Львів", "Одеса"],
    city: "Місто",
    pickedCity: "Київ, Київська",
    point: "Відділення або поштомат",
    points: ["Відділення 1: Fake branch 1, Kyiv", "Поштомат 2: Fake locker 2, Kyiv"],
  },
] as const;

for (const scenario of scenarios) {
  test(`a popular city fills the pickup city and focuses its point picker (${scenario.locale})`, async ({
    page,
    shopper,
    admin,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await admin.createShippingMethod({
      code: `popular_city_${scenario.locale}_${String(testInfo.retry)}`,
      title: "Test pickup point",
      kind: "pickup_point",
      providerCode: "fake",
      pricing: { type: "flat", amount: 4500 },
    });
    const hoodie = await shopper.variantBySku("demo-hoodie", "DEMO-HOODIE-BLACK-M");
    await shopper.addToCart(hoodie.id, 1);
    await page.goto(`/${scenario.locale}/checkout`);
    const email = uniqueEmail(testInfo, "popular-city");
    if (scenario.locale === "en") await fillContactDetails(page, { email });
    else await fillUkrainianContact(page, email);
    await openCheckoutSection(page, scenario.delivery);

    const delivery = page.getByRole("group", { name: scenario.delivery, exact: true });
    const pickup = delivery.getByRole("radio", { name: "Test pickup point" });
    await pickup.check();
    await expect(pickup).toBeChecked();
    const city = delivery.getByRole("combobox", { name: scenario.city });
    const chips = delivery.getByRole("group", { name: scenario.group });
    const kyiv = chips.getByRole("button", { name: scenario.chips[0] });
    await expect(chips).toBeVisible();
    await expect(chips.getByRole("button")).toHaveText([...scenario.chips]);
    const groupBox = await chips.boundingBox();
    if (groupBox === null) throw new Error("Popular cities group has no bounding box");
    const { scrollWidth, clientWidth } = await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return { scrollWidth, clientWidth };
    });
    expect(scrollWidth, "page width without horizontal overflow").toBeLessThanOrEqual(clientWidth);
    expect(groupBox.x + groupBox.width, "chip group right edge").toBeLessThanOrEqual(clientWidth);
    for (const name of scenario.chips) {
      const box = await chips.getByRole("button", { name, exact: true }).boundingBox();
      if (box === null) throw new Error(`City chip ${name} has no bounding box`);
      expect(box.width, `${name} width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${name} height`).toBeGreaterThanOrEqual(44);
      expect(box.x, `${name} left edge`).toBeGreaterThanOrEqual(groupBox.x);
      expect(box.x + box.width, `${name} right edge`).toBeLessThanOrEqual(
        groupBox.x + groupBox.width,
      );
    }
    await city.focus();
    await page.keyboard.press("Tab");
    await expect(kyiv).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(city).toHaveValue(scenario.pickedCity);
    await expect(chips).toHaveCount(0);
    const point = delivery.getByRole("combobox", { name: scenario.point });
    await expect(point).toBeFocused();
    await expect(delivery.getByRole("option", { includeHidden: true })).toHaveCount(2);
    await point.press("ArrowDown");
    const list = delivery.getByRole("listbox", { name: scenario.point });
    await expect(list.getByRole("option")).toHaveText([...scenario.points]);

    await city.clear();
    await expect(chips).toBeVisible();
    await expect(point).toHaveCount(0);
  });
}
