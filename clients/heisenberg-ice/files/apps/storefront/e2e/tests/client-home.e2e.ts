import type { Page } from "@playwright/test";
import { E2E_ORIGIN } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { readLayoutShifts, watchLayoutShifts } from "../support/layout-shift.ts";
import { SHOP_NAME } from "../support/shop-name.ts";

// Direction E's pine hero card and delivery line replace the template's playful ornaments.

const SECTION_IDS = [
  "home-hero",
  "home-delivery",
  "home-new-products",
  "home-banners",
  "home-categories",
  "home-about",
  "home-trust",
];

const COPY = {
  en: {
    heading: "Everything for the bar and café.",
    ice: "Order ice",
    catalog: "Browse the catalog",
    delivery: "How we deliver",
    facts: ["Order online", "Delivery", "For venues"],
    details: [
      "Ice and supplies in one cart.",
      "In the city: courier or pickup. Across Ukraine: Nova Post.",
      "Cafés, bars, restaurants and catering.",
    ],
  },
  uk: {
    heading: "Усе для бару й кав’ярні.",
    ice: "Замовити лід",
    catalog: "До каталогу",
    delivery: "Як ми возимо",
    facts: ["Замовлення на сайті", "Доставка", "Для закладів"],
    details: [
      "Лід і витратні матеріали в одному кошику.",
      "У місті — кур’єр або самовивіз; по Україні — Нова пошта.",
      "Кав’ярні, бари, ресторани й кейтеринг.",
    ],
  },
} as const;

const DELIVERY_COPY = {
  en: {
    method: "In the city: courier or pickup; across Ukraine: Nova Post",
    time: "Depends on the delivery method",
    question: "How do you deliver?",
    answer:
      "In the city, we deliver by courier or you can pick up your order. Across Ukraine, we ship with Nova Post.",
  },
  uk: {
    method: "У місті — кур’єр або самовивіз; по Україні — Нова пошта",
    time: "Залежить від способу доставки",
    question: "Як ви доставляєте замовлення?",
    answer:
      "У місті доставляємо кур’єром, або ви можете забрати замовлення самі. По Україні відправляємо Новою поштою.",
  },
} as const;

async function expectForkHome(page: Page, locale: keyof typeof COPY): Promise<void> {
  const copy = COPY[locale];
  const main = page.getByRole("main");
  await expect(main.locator("h1")).toHaveCount(1);
  await expect(main.locator("h1")).toHaveText(SHOP_NAME[locale]);
  await expect(main.locator("h1")).toHaveClass("sr-only");
  const hero = main.locator("[data-hero]");
  await expect(hero.getByRole("heading", { level: 2 })).toHaveText(copy.heading);
  await expect(hero.getByRole("link")).toHaveCount(2);
  // Direction E: the catalog is the first (primary) action, ice the second.
  await expect(hero.getByRole("link")).toHaveText([copy.catalog, copy.ice]);
  await expect(hero.getByRole("link", { name: copy.ice, exact: true })).toHaveAttribute(
    "href",
    `/${locale}/c/ice`,
  );
  await expect(hero.getByRole("link", { name: copy.catalog, exact: true })).toHaveAttribute(
    "href",
    `/${locale}/catalog`,
  );
  for (const link of await hero.getByRole("link").all()) await expect(link).toBeVisible();
  const delivery = main.locator('[data-home-section-id="home-delivery"]');
  await expect(delivery.getByRole("heading", { level: 2 })).toHaveText(copy.delivery);
  await expect(delivery.getByRole("listitem")).toHaveCount(3);
  await expect(delivery.locator("strong")).toHaveText([...copy.facts]);
  await expect(delivery.locator("p")).toHaveText([...copy.details]);
  // Wait for the streamed data, not just its heading-bearing skeleton.
  await expect(main.locator('[data-home-section="productRow"] article')).toHaveCount(4);
  await expect(main.locator('[data-home-section="banners"] li')).toHaveCount(3);
  expect(
    await main
      .locator("[data-home-section-id]")
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-home-section-id")),
      ),
  ).toEqual(SECTION_IDS);
}

/** Sideways scroll of the page, with the elements reaching past the viewport's end edge for the failure message. */
async function horizontalOverflow(page: Page): Promise<{ overflow: number; offenders: string[] }> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const width = root.clientWidth;
    const offenders = [...document.querySelectorAll("body *")]
      .filter((element) => element.getBoundingClientRect().right > width + 0.5)
      .slice(0, 6)
      .map((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const name = element.getAttribute("class") ?? "";
        return `${element.tagName.toLowerCase()}.${name.slice(0, 60)} right=${String(Math.round(box.right))} transform=${style.transform}`;
      });
    return {
      overflow: root.scrollWidth - width,
      offenders: [
        `clientWidth=${String(width)} scrollWidth=${String(root.scrollWidth)}`,
        ...offenders,
      ],
    };
  });
}
for (const locale of ["en", "uk"] as const) {
  test(`fork delivery ${locale}: product note, delivery page and FAQ agree`, async ({ page }) => {
    const copy = DELIVERY_COPY[locale];
    await page.goto(`/${locale}/p/demo-t-shirt`);
    const note = page.locator("[data-product-note]");
    await expect(note).toContainText(copy.method);
    await note
      .getByRole("link", { name: locale === "uk" ? "Доставка й оплата" : "Delivery and payment" })
      .click();
    const table = page.getByRole("main").getByRole("table");
    await expect(table.getByRole("rowheader")).toHaveText(copy.method);
    await expect(table.getByRole("cell", { name: copy.time, exact: true })).toBeVisible();

    await page.goto(`/${locale}/faq`);
    await page.locator("summary", { hasText: copy.question }).click();
    await expect(page.getByRole("region", { name: copy.question })).toContainText(copy.answer);
  });

  for (const width of [1280, 360]) {
    test(`fork home ${locale} at ${width}px: sections, hero links, delivery, reveals and CLS`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await context.addCookies([
        { name: "fluxkit_theme", value: width === 360 ? "dark" : "light", url: E2E_ORIGIN },
      ]);
      await watchLayoutShifts(page, "main [data-hero]");
      await page.goto(`/${locale}`);
      await expectForkHome(page, locale);
      const hero = page.locator("main [data-hero]");
      // One described placeholder picture, lazy: shown from lg, never downloaded by a phone (it is display: none there).
      const art = hero.locator("img");
      await expect(art).toHaveCount(1);
      await expect(art).toHaveAttribute("loading", "lazy");
      await expect(art).toHaveAttribute(
        "alt",
        locale === "uk"
          ? "Холодні напої у прозорих стаканчиках із трубочками"
          : "Cold drinks in clear cups with straws",
      );
      if (width === 1280) {
        await expect(art).toBeVisible();
        expect(await art.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(
          0,
        );
      } else {
        await expect(art).toBeHidden();
        expect(await art.evaluate((image: HTMLImageElement) => image.currentSrc)).toBe("");
      }
      // The opening content stays opaque; it is never gated on an animation or image request.
      expect(
        await hero.locator("h2").evaluate((heading) => {
          for (let node: Element | null = heading; node !== null; node = node.parentElement) {
            if (Number(getComputedStyle(node).opacity) !== 1) return false;
          }
          return true;
        }),
      ).toBe(true);
      expect(
        await hero.evaluate((element) => element.getAnimations({ subtree: true }).length),
      ).toBe(0);
      await expect(page.locator('main [data-home-reveal="fade-up"]')).toHaveCount(5);
      const sideways = await horizontalOverflow(page);
      expect(sideways.overflow, sideways.offenders.join(" | ")).toBeLessThanOrEqual(0);
      if (width === 1280) {
        const artBox = await art.boundingBox();
        const heroBox = await hero.boundingBox();
        expect(artBox).not.toBeNull();
        expect(heroBox).not.toBeNull();
        if (artBox && heroBox) {
          expect(artBox.x).toBeGreaterThanOrEqual(heroBox.x);
          expect(artBox.x + artBox.width).toBeLessThanOrEqual(heroBox.x + heroBox.width);
        }
      }
      await page.mouse.wheel(0, 3000);
      await page.waitForTimeout(800);
      const shifts = await readLayoutShifts(page);
      expect(shifts.readyAt).not.toBeNull();
      expect(shifts.afterReady, shifts.sources.join(" | ")).toBeLessThan(0.05);
      expect(shifts.beforeReady).toBeLessThan(0.05);
    });
  }

  test(`fork home ${locale}: reduced motion keeps content visible without hero or reveal animations`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/${locale}`);
      await expectForkHome(page, locale);
      expect(
        await page
          .locator("main [data-hero]")
          .evaluate((element) => element.getAnimations({ subtree: true }).length),
      ).toBe(0);
      await expect(page.locator("main [data-home-reveal]")).toHaveCount(5);
      for (const section of await page.locator("main [data-home-section-id]").all()) {
        await section.scrollIntoViewIfNeeded();
        await expect(section).toBeVisible();
        await expect(section).toHaveCSS("opacity", "1");
      }
      expect(
        await page
          .locator("main [data-home-reveal]")
          .evaluateAll((elements) =>
            elements.every(
              (element) =>
                getComputedStyle(element).opacity === "1" &&
                element.getAnimations({ subtree: false }).length === 0,
            ),
          ),
      ).toBe(true);
      const sideways = await horizontalOverflow(page);
      expect(sideways.overflow, sideways.offenders.join(" | ")).toBeLessThanOrEqual(0);
    }
  });
}
