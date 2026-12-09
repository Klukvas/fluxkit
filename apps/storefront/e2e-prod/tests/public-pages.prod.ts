import { pressOrTap, desktopViewport } from "../support/mobile.ts";
import { expect, test } from "../support/fixtures.ts";
import { noOverflow } from "../support/public-ui.ts";
import { message } from "../support/messages.ts";
import { escapeRegex } from "../support/journeys.ts";

const pages = [
  ["delivery-and-payment", "shopPages.delivery.title"],
  ["returns", "shopPages.returns.title"],
  ["faq", "shopPages.faq.title"],
  ["about", "shopPages.about.title"],
  ["size-guide", "shopPages.sizeGuide.title"],
  ["contacts", "shopPages.contacts.title"],
  ["legal/privacy", "legal.privacy.title"],
  ["legal/terms", "legal.terms.title"],
  ["legal/cookies", "legal.cookies.title"],
] as const;

for (const locale of ["uk", "en"] as const) {
  test(
    `${locale}: shop and legal pages have localized metadata, links and readable mobile content`,
    { tag: "@mobile" },
    async ({ page }) => {
      await desktopViewport(page, { width: 375, height: 812 });
      for (const [slug, key] of pages) {
        await test.step(`Read ${slug} and its canonical metadata`, async () => {
          expect((await page.goto(`/${locale}/${slug}`))?.status()).toBe(200);
          const title = message(locale, key);
          await expect(page.locator("main h1")).toHaveCount(1);
          await expect(page.locator("main h1")).toHaveText(title);
          await expect(page).toHaveTitle(new RegExp(`^${escapeRegex(title)}`));
          await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
            "href",
            new RegExp(`/${locale}/${slug}$`),
          );
          await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
          await noOverflow(page);
          expect(await page.getByRole("main").innerText()).not.toMatch(
            /TODO|src\/config|\[[^\]]*\]/,
          );
          if (slug !== "size-guide") {
            await expect(
              page.getByRole("contentinfo").locator(`a[href="/${locale}/${slug}"]`),
            ).toBeVisible();
          }
        });
      }
      await test.step("Contacts agree between page and footer; FAQ works with the keyboard", async () => {
        await page.goto(`/${locale}/contacts`);
        const contacts = page.getByRole("main").locator('a[href^="tel:"], a[href^="mailto:"]');
        expect(await contacts.count()).toBeGreaterThan(0);
        for (const contact of await contacts.all()) {
          const href = await contact.getAttribute("href");
          expect(href).not.toBeNull();
          await expect(
            page
              .getByRole("contentinfo")
              .locator(`a[href="${href ?? ""}"]`)
              .first(),
          ).toBeVisible();
        }
        await page.goto(`/${locale}/faq`);
        const details = page.getByRole("main").locator("details").first();
        const summary = details.locator("summary");
        await expect(details).not.toHaveAttribute("open", "");
        await summary.focus();
        await pressOrTap(summary);
        await expect(details).toHaveAttribute("open", "");
        await pressOrTap(summary, "Space");
        await expect(details).not.toHaveAttribute("open", "");
        await expect(
          page.getByRole("main").locator(`a[href="/${locale}/size-guide"]`),
        ).toBeVisible();
      });
    },
  );
}

test("sitemap and robots publish public routes while optional blog and coupons remain off", async ({
  smoke,
  page,
}) => {
  await test.step("Read sitemap and robots without crawling listed routes", async () => {
    const sitemap = await page.goto("/sitemap.xml");
    if (sitemap === null) throw new Error("Sitemap response missing");
    expect(sitemap.status()).toBe(200);
    const xml = await sitemap.text();
    expect(xml).toContain("<urlset");
    for (const locale of ["uk", "en"]) {
      for (const [slug] of pages.filter(([slug]) => !slug.startsWith("legal/")))
        expect(xml).toContain(`/${locale}/${slug}</loc>`);
    }
    expect(xml).not.toMatch(/\/account|\/checkout|\/cart|\/order\//);
    const robots = await page.goto("/robots.txt");
    if (robots === null) throw new Error("Robots response missing");
    expect(robots.status()).toBe(200);
    expect(await robots.text()).toMatch(/Sitemap: https:\/\/.+\/sitemap\.xml/);
  });
  await test.step("Inspect feature-off configuration, routes and links passively", async () => {
    const config = await smoke.api.json<{ features: string[] }>("/store/config");
    expect(config.features).not.toContain("blog");
    expect(config.features).not.toContain("coupons");
    expect((await smoke.api.fetch("/store/blog/posts?locale=uk")).status()).toBe(404);
    await page.goto("/uk/blog");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      message("uk", "notFound.title"),
    );
    await expect(page.locator('a[href="/uk/blog"]')).toHaveCount(0);
  });
});

test("privacy documents disclose actual cookie names and legal review state without a consent dialog", async ({
  page,
}) => {
  await test.step("Read the cookie table and default-text review notice", async () => {
    await page.goto("/en/legal/cookies");
    await expect(
      page.getByText(message("en", "legal.placeholder.title"), { exact: true }),
    ).toBeVisible();
    const table = page.getByRole("table", {
      name: message("en", "legal.cookies.tableCaption"),
      exact: true,
    });
    await expect(table.getByRole("row")).toHaveCount(4);
    for (const name of ["fluxkit_cart", "fluxkit_customer_session", "fluxkit_theme"])
      await expect(table).toContainText(name);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goto("/en/legal/terms");
    expect(
      await page
        .getByRole("main")
        .getByRole("heading", { level: 2, name: /^\d+\. / })
        .count(),
    ).toBeGreaterThanOrEqual(10);
    await expect(page.getByRole("main")).not.toContainText("{");
    expect((await page.goto("/en/legal/fluxkit-smoke-missing-page"))?.status()).toBe(404);
  });
});
