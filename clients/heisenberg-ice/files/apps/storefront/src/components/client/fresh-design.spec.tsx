import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CustomSectionProps } from "../../lib/custom-sections";
import type { ProductCardModel } from "../../lib/product-card-model";
import type { ProductCardSlotProps } from "../../lib/slots";
import en from "../../messages-extra/en.json";
import uk from "../../messages-extra/uk.json";
import { FreshGridCard } from "../cards/fresh-grid-card";
import { AnnouncementBar } from "./announcement-bar";
import { DeliverySteps } from "./delivery-steps";
import { FreshHero } from "./fresh-hero";

vi.mock("../../config/slots", () => ({
  slots: {
    "product-card.badges": [
      ({ card }: ProductCardSlotProps) => <span data-fresh-badge={card.listingKey} />,
    ],
    "product-card.actions": [
      ({ card }: ProductCardSlotProps) => <span data-fresh-action={card.listingKey} />,
    ],
  },
}));

const card: ProductCardModel = {
  id: "ice",
  listingKey: "ice-cubes",
  title: "Ice — cubes",
  href: "/en/p/ice?opt.shape=cubes",
  image: { src: null, alt: "Ice cubes" },
  brand: { name: "Ice maker", href: "/en/catalog?brand=ice-maker" },
  price: "120.00 UAH",
  priceLabel: "Price",
  note: null,
  availability: { text: "Available", variant: "success", badge: false },
  purchase: { kind: "choose", label: "Choose options", shortLabel: "Options" },
};

describe("direction D client surfaces", () => {
  for (const [locale, messages] of [
    ["uk", uk],
    ["en", en],
  ] as const) {
    const props: CustomSectionProps = {
      id: "hero",
      headingId: "hero-title",
      locale,
      t: createTranslator(messages, locale),
      isFirst: true,
      width: "full",
    };

    it(`${locale}: labels the dark hero with an h2 and decorative art without text`, () => {
      const html = renderToStaticMarkup(<FreshHero {...props} />);
      expect(html).toContain('data-theme="dark"');
      expect(html).toContain('data-hero=""');
      expect(html).toContain('data-home-section-id="hero"');
      expect(html).toMatch(/<h2 id="hero-title"/);
      expect(html).not.toContain("<h1");
      expect(html).toContain(`href="/${locale}/c/ice"`);
      expect(html).toContain(`href="/${locale}/catalog"`);
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('focusable="false"');
      expect(html).not.toMatch(/<text\b|<figcaption\b/);
      expect(html).toContain(messages["custom.freshHero.eyebrow"]);
    });

    it(`${locale}: renders three delivery facts and a desktop-only announcement`, () => {
      const html = renderToStaticMarkup(<DeliverySteps {...props} />);
      expect(html).toContain('data-home-section-id="hero"');
      expect(html.match(/<li\b/g)).toHaveLength(3);
      const facts =
        locale === "uk"
          ? [
              "Замовлення на сайті",
              "Лід і витратні матеріали в одному кошику.",
              "Доставка",
              "Умови й зони доставки — на сторінці «Доставка й оплата».",
              "Для закладів",
              "Кавʼярні, бари, ресторани й кейтеринг.",
            ]
          : [
              "Order online",
              "Ice and supplies in one cart.",
              "Delivery",
              "Terms and areas are on the Delivery and payment page.",
              "For venues",
              "Cafés, bars, restaurants and catering.",
            ];
      for (const fact of facts) expect(html).toContain(fact);
      expect(html).not.toContain("<ol");
      const announcement = renderToStaticMarkup(<AnnouncementBar locale={locale} t={props.t} />);
      expect(announcement).toContain('data-theme="dark"');
      expect(announcement).toContain("bg-accent text-accent-foreground max-lg:hidden");
    });
  }

  it("keeps the split title, brand link, spoken price, purchase action and both slots", () => {
    const html = renderToStaticMarkup(
      <FreshGridCard
        card={card}
        headingLevel="h3"
        eager={false}
        locale="en"
        t={createTranslator(en, "en")}
      />,
    );
    expect(html).toContain("<h3");
    expect(html.match(/href="\/en\/p\/ice\?opt.shape=cubes"/g)).toHaveLength(2);
    expect(html).toContain('href="/en/catalog?brand=ice-maker"');
    const brandLink = /<a\b[^>]*href="\/en\/catalog\?brand=ice-maker"[^>]*>/.exec(html)?.[0];
    expect(brandLink).toContain("pointer-coarse:pointer-events-none");
    expect(brandLink).toContain("relative z-10 inline-flex");
    expect(brandLink).toContain("focus-visible:outline-2");
    expect(brandLink).not.toMatch(/tabindex="-1"|aria-hidden="true"/);
    expect(html).toMatch(/<h3\b[^>]*title="Ice — cubes"/);
    expect(html).toContain("after:absolute after:inset-0");
    expect(html).toMatch(/<h3\b[^>]*>[\s\S]*?Ice — cubes<\/a><\/h3>/);
    expect(html).toMatch(/<span class="sr-only">Price<\/span><span>120.00 UAH<\/span>/);
    expect(html).toContain('<span class="sr-only">Available</span>');
    expect(html).toContain('data-fresh-badge="ice-cubes"');
    expect(html).toContain('data-fresh-action="ice-cubes"');
    expect(html.indexOf("data-fresh-action")).toBeLessThan(html.indexOf("<h3"));
    expect(html).toContain('class="relative z-10 inline-flex min-h-11');
  });

  it("shows exceptional availability as an image badge and leaves no purchase link", () => {
    const html = renderToStaticMarkup(
      <FreshGridCard
        card={{
          ...card,
          brand: null,
          availability: { text: "Unavailable", variant: "danger", badge: true },
          purchase: null,
        }}
        headingLevel="h2"
        eager={false}
        locale="en"
        t={createTranslator(en, "en")}
      />,
    );
    expect(html).toContain("<h2");
    expect(html.match(/href="\/en\/p\/ice\?opt.shape=cubes"/g)).toHaveLength(1);
    expect(html).toMatch(/class="[^"]*absolute top-5[^"]*">Unavailable<\/span>/);
    expect(html).not.toContain('<span class="sr-only">Unavailable</span>');
    const actionWrapper = /<div class="([^"]*min-h-11[^"]*)">/.exec(html)?.[1];
    expect(actionWrapper).toMatch(/\bflex\b.*\bw-full\b.*\bflex-col\b/);
    expect(actionWrapper).not.toMatch(/\bz-\d+\b/);
  });
});
