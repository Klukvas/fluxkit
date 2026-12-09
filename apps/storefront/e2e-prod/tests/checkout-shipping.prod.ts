import { hasTouch, pressOrTap, desktopViewport, activate, choose } from "../support/mobile.ts";
import type { ShippingOptions } from "@fluxkit/api-client";
import { test, expect } from "../support/fixtures.ts";
import { addProductToCart, openAvailableProduct } from "../support/catalog.ts";
import { tabTo, chooseDirectoryOption } from "../support/keyboard.ts";
import { escapeRegex } from "../support/journeys.ts";
import { message } from "../support/messages.ts";
import {
  hasNovaPostPickupPoints,
  novaPostCityUnavailable,
  novaPostPointsUnavailable,
  readNovaPostKyiv,
} from "../support/checkout-assertions.ts";

test(
  "offered Nova Post city and branch directories work with keyboard selection without a waybill",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const locale = "uk";
    await desktopViewport(page, { width: 375, height: 812 });
    const identity = smoke.guestIdentity("shipping-directory");
    const product = await openAvailableProduct(page, smoke.api, { locale });
    await addProductToCart(page, product, locale);
    const { options } = await smoke.api.json<ShippingOptions>(
      "/store/shipping/options?country=UA&locale=uk",
    );
    const nova = options.find(
      (option) =>
        option.available && option.kind === "pickup_point" && option.providerCode === "nova_post",
    );
    test.skip(
      !nova,
      "Nova Post pickup is not offered for this nonempty cart; real directory lookup is unavailable.",
    );
    if (!nova) throw new Error("Missing offered Nova Post pickup.");
    await page.goto("/uk/checkout");
    await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
    for (const [key, value] of Object.entries({
      email: identity.email,
      phone: identity.phone,
      firstName: identity.firstName,
      lastName: identity.lastName,
    }))
      await page.getByLabel(message(locale, `checkout.field.${key}`), { exact: true }).fill(value);
    await activate(
      page.getByRole("button", {
        name: message(locale, "checkout.section.continue.delivery"),
        exact: true,
      }),
    );
    await choose(page.getByRole("radio", { name: new RegExp(`^${escapeRegex(nova.title)}`) }));
    const city = page.getByRole("combobox", {
      name: message(locale, "checkout.shipping.city.label"),
      exact: true,
    });
    const [cities] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/store/shipping/providers/nova_post/cities",
      ),
      city.fill("Київ"),
    ]);
    expect(cities.status()).toBe(200);
    const kyiv = readNovaPostKyiv(await cities.json());
    test.skip(kyiv === null, novaPostCityUnavailable);
    if (!kyiv) throw new Error("The directory did not offer the intended Kyiv city.");
    const cityLabel =
      kyiv.region === null
        ? kyiv.name
        : message(locale, "checkout.shipping.city.option", {
            name: kyiv.name,
            region: kyiv.region,
          });
    const point = page.getByRole("combobox", {
      name: message(locale, "checkout.shipping.point.label"),
      exact: true,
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
    test.skip(!hasNovaPostPickupPoints(await points.json()), novaPostPointsUnavailable);
    await chooseDirectoryOption(page, point);
    await city.fill("");
    await expect(point).toHaveCount(0);
    await expect(
      page.getByText(message(locale, "checkout.shipping.point.needCity"), { exact: true }),
    ).toBeVisible();
    await test.step("Activate a popular city chip and focus its branch picker", async () => {
      const chips = page.getByRole("group", {
        name: message(locale, "checkout.shipping.city.popular.label"),
        exact: true,
      });
      const kyiv = chips.getByRole("button", {
        name: message(locale, "checkout.shipping.city.popular.kyiv"),
        exact: true,
      });
      await expect(kyiv).toBeVisible();
      const bounds = await kyiv.boundingBox();
      if (!bounds) throw new Error("Popular city chip has no bounds.");
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
      if (!(await hasTouch(page))) await tabTo(page, kyiv);
      await pressOrTap(kyiv);
      await expect(point).toBeFocused();
    });
    expect(smoke.ledger.checkouts).toHaveLength(0);
  },
);
