import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { freshHeroImage, freshHeroLinks } from "../../config/home";
import type { CustomSectionProps } from "../../lib/custom-sections";
import type { ProductCardModel } from "../../lib/product-card-model";
import type { ProductCardSlotProps } from "../../lib/slots";
import { messagesByLocale } from "../../messages";
import en from "../../messages-extra/en.json";
import uk from "../../messages-extra/uk.json";
import { FreshGridCard } from "../cards/fresh-grid-card";
import { linkButton, secondaryLinkButton } from "../styles";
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

describe("direction E client surfaces", () => {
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

    it(`${locale}: offers city delivery, pickup and Nova Post without a fixed delivery time`, () => {
      const copy = messagesByLocale[locale];
      const offer =
        locale === "uk"
          ? [/міст/iu, /кур’єр/u, /самовивіз|забрати/u, /Україн/u, /Нов(?:а|ою) пошт(?:а|ою)/u]
          : [/city/i, /courier/i, /pickup|pick up/i, /Ukraine/i, /Nova Post/i];
      for (const key of [
        "shopPages.delivery.summary",
        "shopPages.delivery.methods.courier.method",
        "shopPages.faq.delivery.answer",
        "shopPages.about.who.body",
        "custom.deliverySteps.deliver.text",
      ]) {
        const text = copy[key];
        for (const part of offer) expect(text, key).toMatch(part);
        expect(text, key).not.toMatch(/1\s*[-–—]\s*3/u);
      }
      expect(copy["shopPages.delivery.methods.courier.time"]).not.toMatch(/\d/u);
    });

    it(`${locale}: the trust row makes a short delivery claim; the product note keeps the full sentence`, () => {
      // Improve UI plan 8 (2026-12-09): the same sentence twice, 100 px apart on the product page, read as a repeat.
      const copy = messagesByLocale[locale];
      expect(copy["trust.delivery"]).toBe(
        locale === "uk"
          ? "Доставка містом і по Україні"
          : "Delivery in the city and across Ukraine",
      );
      expect(copy["shopPages.delivery.summary"]).not.toContain(copy["trust.delivery"]);
    });

    it(`${locale}: explains carrier payment without promising a delivery quote`, () => {
      const copy = messagesByLocale[locale];
      const carrierPayment =
        locale === "uk" ? /перевізнику при отриманні/u : /pay the carrier on delivery/i;
      const quote = locale === "uk" ? /вартіст|цін/u : /\b(?:cost|price|quote|estimate)s?\b/i;
      for (const key of [
        "shopPages.delivery.methods.courier.cost",
        "shopPages.delivery.methods.note",
        "shopPages.faq.delivery.answer",
      ]) {
        expect(copy[key], key).toMatch(carrierPayment);
        expect(copy[key], key).not.toMatch(quote);
        expect(copy[key], key).not.toMatch(/\d/u);
      }
    });

    it(`${locale}: labels the pine hero with an h2, the catalog first, and a lazy placeholder picture`, () => {
      const html = renderToStaticMarkup(<FreshHero {...props} />);
      expect(html).toContain('data-theme="dark"');
      expect(html).toContain('data-hero=""');
      expect(html).toContain('data-home-section-id="hero"');
      expect(html).toMatch(/<h2 id="hero-title"/);
      expect(html).not.toContain("<h1");
      const links = [...html.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)];
      // Direction E: the whole catalog is the primary action, ice the secondary one.
      expect(links.map((link) => link[2])).toEqual([
        messages["custom.freshHero.catalog"],
        messages["custom.freshHero.ice"],
      ]);
      expect(freshHeroLinks).toEqual({ primary: "/catalog", secondary: "/c/ice" });
      for (const [label, href, className] of [
        [messages["custom.freshHero.catalog"], freshHeroLinks.primary, linkButton],
        [messages["custom.freshHero.ice"], freshHeroLinks.secondary, secondaryLinkButton],
      ]) {
        const attributes = links.find((link) => link[2] === label)?.[1];
        expect(attributes?.match(/(?:^|\s)href="([^"]*)"/)?.[1], label).toBe(`/${locale}${href}`);
        expect(attributes?.match(/(?:^|\s)class="([^"]*)"/)?.[1], label).toBe(className);
      }
      // One picture, described, lazy (hidden below lg, so a phone never downloads it), after the text in the document.
      const pictures = [...html.matchAll(/<img\b[^>]*>/g)].map((match) => match[0]);
      expect(pictures).toHaveLength(1);
      expect(pictures[0]).toContain(`alt="${messages["custom.freshHero.imageAlt"]}"`);
      expect(pictures[0]).toContain('loading="lazy"');
      expect(pictures[0]).toContain(encodeURIComponent(freshHeroImage.src));
      expect(html).toMatch(/<div class="relative hidden [^"]*lg:block"><img/);
      expect(html.indexOf("<h2")).toBeLessThan(html.indexOf("<img"));
      expect(html).not.toMatch(/<svg\b|<figcaption\b/);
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
              "У місті — кур’єр або самовивіз; по Україні — Нова пошта.",
              "Для закладів",
              "Кав’ярні, бари, ресторани й кейтеринг.",
            ]
          : [
              "Order online",
              "Ice and supplies in one cart.",
              "Delivery",
              "In the city: courier or pickup. Across Ukraine: Nova Post.",
              "For venues",
              "Cafés, bars, restaurants and catering.",
            ];
      for (const fact of facts) expect(html).toContain(fact);
      expect(html).not.toContain("<ol");
      const announcement = renderToStaticMarkup(<AnnouncementBar locale={locale} t={props.t} />);
      expect(announcement).toContain('data-theme="dark"');
      // Direction E: a pine bar (the muted surface of the dark tokens), no mint fill.
      expect(announcement).toContain("bg-muted text-foreground max-lg:hidden");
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
    expect(html).toMatch(/<h3[^>]*line-clamp-4 sm:line-clamp-2/);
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
    expect(html).toMatch(
      /class="[^"]*absolute top-2[^"]*max-sm:px-1\.5 max-sm:text-xs[^"]*">Unavailable<\/span>/,
    );
    expect(html).not.toContain('<span class="sr-only">Unavailable</span>');
    const actionWrapper = /<div class="([^"]*min-h-11[^"]*)">/.exec(html)?.[1];
    expect(actionWrapper).toMatch(/\bflex\b.*\bw-full\b.*\bflex-col\b/);
    expect(actionWrapper).not.toMatch(/\bz-\d+\b/);
  });
});
