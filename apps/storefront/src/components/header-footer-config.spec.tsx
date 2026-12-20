import type { Locale } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { messagesByLocale } from "../messages";
import { contactsView } from "../lib/contacts";
import type { FooterConfig } from "../layout/footer-layout";
import type { HeaderConfig, NavigationCategory } from "../layout/header-layout";
import { I18nProvider } from "./i18n-provider";
import { SessionProvider } from "./session-provider";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { leftoverText, sentinelTranslator, textAttributes } from "./test-helpers";

// Independent of the UI slots a fork fills in `config/slots.tsx` (plan S1): this spec checks what the header and footer configs
// render. Where the slots render, and that empty slots add nothing, is `slot-places.spec.tsx`; filled slots, the fork run.
vi.mock("../config/slots", () => import("../test-support/template-defaults"));

const route = vi.hoisted(() => ({ url: new URL("https://storefront.example/en") }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => route.url.pathname,
  useSearchParams: () => route.url.searchParams,
}));

const t = sentinelTranslator();
const sentinelMessages = Object.fromEntries(
  Object.keys(messagesByLocale.en).map((key) => [key, `§${key}`]),
);
const categories = [
  { slug: "shoes", name: "§cat-shoes" },
  { slug: "hats", name: "§cat-hats" },
  { slug: "bags", name: "§cat-bags" },
];
const contacts = contactsView({
  phones: [{ tel: "+380441234567", display: "+380 44 123 45 67" }],
  email: null,
  addressKey: null,
  hoursKey: null,
  links: [],
  mapHref: null,
});

function header(
  config: HeaderConfig,
  searchEnabled = true,
  navigationCategories: readonly NavigationCategory[] = categories,
  { locale = "en", url = `/${locale}` }: { locale?: Locale; url?: string } = {},
): string {
  route.url = new URL(url, route.url.origin);
  return renderToStaticMarkup(
    <I18nProvider locale={locale} messages={sentinelMessages}>
      <SessionProvider locale={locale}>
        <SiteHeader
          locale={locale}
          t={t}
          categories={navigationCategories}
          searchEnabled={searchEnabled}
          showThemeSwitch
          config={config}
        />
      </SessionProvider>
    </I18nProvider>,
  );
}

function currentPageLinks(
  html: string,
): { href: string | undefined; className: string | undefined }[] {
  return (html.match(/<a [^>]+>/g) ?? [])
    .filter((link) => link.includes('aria-current="page"'))
    .map((link) => ({
      href: / href="([^"]+)"/.exec(link)?.[1],
      className: / class="([^"]+)"/.exec(link)?.[1],
    }));
}

/** `themeInHeader` false: the footer's own theme switch checks run as for a header without the `theme` control. */
function footer(
  config: FooterConfig,
  shopLinks = [{ labelKey: "shopPages.faq.title", href: "/faq" }],
  showThemeSwitch = true,
  themeInHeader = false,
) {
  return renderToStaticMarkup(
    <SiteFooter
      locale="en"
      t={t}
      year={2026}
      showThemeSwitch={showThemeSwitch}
      themeInHeader={themeInHeader}
      shopLinks={shopLinks}
      contacts={contacts}
      config={config}
    />,
  );
}

/** Positions of markers in the markup, to compare the rendered order with the configured one. */
function order(html: string, markers: readonly string[]): number[] {
  return markers.map((marker) => {
    const index = html.indexOf(marker);
    expect(index, marker).toBeGreaterThan(-1);
    return index;
  });
}
const ascending = (values: number[]) => [...values].sort((a, b) => a - b);

const markers = {
  menu: 'aria-label="§nav.menu"',
  logo: 'class="fk-logo"',
  navigation: 'class="fk-header-nav"',
  search: "fk-header-search",
  controls: 'class="fk-header-end"',
  language: 'aria-label="§locale.switcher.label"',
  cart: 'href="/en/cart"',
  account: "§nav.account.loading",
};

describe("SiteHeader follows config/header.ts", () => {
  it("renders the same plain language list in the named phone section and the row disclosure", () => {
    const config: HeaderConfig = {
      blocks: ["menu", "logo", "navigation", "controls"],
      controls: ["language"],
      navigation: { categoryLimit: 0, links: [{ labelKey: "nav.catalog", href: "/catalog" }] },
    };
    const html = header(config);
    const section = html.match(
      /<nav aria-label="§locale.switcher.label" class="fk-menu-language">(.*?)<\/nav>/,
    )?.[1];
    expect(section).toBeDefined();
    expect(section).not.toContain("<details");
    expect(section).toContain('<span lang="en" aria-current="true"');
    expect(section).toContain('<a lang="uk" hrefLang="uk" href="/uk" class="fk-menu-item">');
    expect(section).toContain('class="fk-flag fk-flag-ua"');
    expect(section).toContain('class="fk-flag fk-flag-gb"');
    const row = html.slice(html.indexOf(markers.controls));
    expect(row).toContain('<nav aria-label="§locale.switcher.label" class="max-sm:hidden">');
    expect(row).toContain(section);

    const withoutMenu = header({ ...config, blocks: ["logo", "controls"] });
    expect(withoutMenu).not.toContain("fk-menu-language");
    expect(withoutMenu).not.toContain('max-sm:hidden"><details');
    const withoutLanguage = header({ ...config, controls: ["cart"] });
    expect(withoutLanguage).not.toContain("fk-menu-language");
    expect(withoutLanguage).not.toContain(markers.language);
  });

  it("renders the blocks and the controls in the configured order", () => {
    const html = header({
      blocks: ["menu", "search", "logo", "navigation", "controls"],
      controls: ["account", "cart", "language"],
      navigation: { categoryLimit: 6, links: [] },
    });
    const blocks = order(html, [
      markers.menu,
      markers.search,
      markers.logo,
      markers.navigation,
      markers.controls,
    ]);
    expect(blocks).toEqual(ascending(blocks));
    const controls = order(html.slice(html.indexOf(markers.controls)), [
      markers.account,
      markers.cart,
      markers.language,
    ]);
    expect(controls).toEqual(ascending(controls));
  });

  it("leaves out unlisted blocks and controls, with no empty landmark or group", () => {
    const html = header({
      blocks: ["logo", "controls"],
      controls: ["cart"],
      navigation: { categoryLimit: 6, links: [{ labelKey: "nav.catalog", href: "/catalog" }] },
    });
    expect(html).not.toContain("<nav");
    expect(html).not.toContain("<details");
    expect(html).not.toContain(markers.search);
    expect(html).not.toContain(markers.language);
    expect(html).not.toContain(markers.account);
    expect(html).toContain(markers.cart);
    const noControls = header({
      blocks: ["logo"],
      controls: [],
      navigation: { categoryLimit: 0, links: [] },
    });
    expect(noControls).not.toContain(markers.controls);
  });

  it("limits the categories and puts the configured links after them, inline and in the menu alike", () => {
    const html = header({
      blocks: ["menu", "logo", "navigation"],
      controls: [],
      navigation: {
        categoryLimit: 2,
        links: [
          { labelKey: "nav.catalog", href: "/catalog" },
          { labelKey: "shopPages.faq.title", href: "/faq" },
        ],
      },
    });
    expect(html.match(/§cat-shoes/g)).toHaveLength(2);
    expect(html.match(/§cat-hats/g)).toHaveLength(2);
    expect(html).not.toContain("§cat-bags");
    const inline = html.slice(html.indexOf(markers.navigation));
    expect(
      order(inline, ["§cat-shoes", "§cat-hats", "§nav.catalog", "§shopPages.faq.title"]),
    ).toEqual(
      ascending(order(inline, ["§cat-shoes", "§cat-hats", "§nav.catalog", "§shopPages.faq.title"])),
    );
    expect(html.match(/<nav aria-label="§nav\.main\.label"/g)).toHaveLength(2);
  });

  it("opens the menu's panel towards the end as the first block on a phone and towards the start as the last; the controls' panels always towards the start", () => {
    const panelOf = (html: string, marker: string) =>
      /class="fk-menu-panel (start|end)-0/.exec(html.slice(html.indexOf(marker)))?.[1];
    const navigation = { categoryLimit: 2, links: [] };
    const orders: [HeaderConfig["blocks"], "start" | "end"][] = [
      [["menu", "logo", "navigation", "search", "controls"], "start"],
      [["navigation", "menu", "search", "logo", "controls"], "start"],
      [["logo", "search", "menu", "navigation"], "end"],
      [["search", "logo", "navigation", "menu"], "end"],
    ];
    for (const [blocks, expected] of orders) {
      const withControls = blocks.includes("controls");
      const html = header({
        blocks,
        controls: withControls ? ["language", "account", "cart"] : [],
        navigation,
      });
      expect(panelOf(html, markers.menu), blocks.join()).toBe(expected);
      if (withControls) expect(panelOf(html, markers.language), blocks.join()).toBe("end");
    }
  });

  it("refuses a config with a structural problem at render (a fork that skipped the tests)", () => {
    expect(() =>
      header({
        blocks: ["controls", "logo"],
        controls: ["cart"],
        navigation: { categoryLimit: 0, links: [] },
      }),
    ).toThrow(/config\/header\.ts is invalid/);
  });

  it("shows no search box when the shop has search off, whatever the config lists", () => {
    const html = header(
      { blocks: ["logo", "search"], controls: [], navigation: { categoryLimit: 0, links: [] } },
      false,
    );
    expect(html).not.toContain(markers.search);
    expect(html).not.toContain('role="combobox"');
  });

  it("keeps every text a message", () => {
    const html = header({
      blocks: ["navigation", "menu", "search", "logo", "controls"],
      controls: ["language", "account", "cart"],
      navigation: { categoryLimit: 3, links: [{ labelKey: "nav.catalog", href: "/catalog" }] },
    });
    expect(leftoverText(html)).toBe("");
    for (const value of textAttributes(html)) expect(value.startsWith("§"), value).toBe(true);
  });
});

describe("SiteFooter follows config/footer.ts", () => {
  it("renders the blocks and the link groups in the configured order, the powered-by line always last", () => {
    const html = footer({
      blocks: ["copyright", "themeSwitch", "navigation", "contacts"],
      navigation: {
        groups: [
          { kind: "links", links: [{ labelKey: "nav.catalog", href: "/catalog" }] },
          { kind: "legal" },
          { kind: "shopPages" },
        ],
      },
    });
    const blocks = order(html, [
      "§footer.copyright",
      'class="fk-theme-form"',
      'aria-label="§footer.nav.label"',
      "<address>",
      "§footer.powered",
    ]);
    expect(blocks).toEqual(ascending(blocks));
    const groups = order(html, [
      'href="/en/catalog"',
      'href="/en/legal/privacy"',
      'href="/en/faq"',
    ]);
    expect(groups).toEqual(ascending(groups));
    expect(html.match(/<nav/g)).toHaveLength(1);
    expect(html.match(/<ul>/g)).toHaveLength(3);
    expect(html.endsWith("<p>§footer.powered</p></div></footer>")).toBe(true);
  });

  it("leaves out unlisted blocks, empty groups, and the navigation when no group has a link", () => {
    const html = footer(
      { blocks: ["copyright", "navigation"], navigation: { groups: [{ kind: "shopPages" }] } },
      [],
      false,
    );
    expect(html).not.toContain("<nav");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("<address");
    expect(html).not.toContain("fk-theme-form");
    expect(html).toContain("§footer.copyright");
    expect(html).toContain("§footer.powered");
  });

  it("keeps every text a message (the phone is the shop's data)", () => {
    const html = footer({
      blocks: ["navigation", "copyright", "themeSwitch"],
      navigation: { groups: [{ kind: "legal" }, { kind: "shopPages" }] },
    });
    expect(leftoverText(html)).toBe("");
    for (const value of textAttributes(html)) expect(value.startsWith("§"), value).toBe(true);
  });

  it("renders text lines from messages in their place and a heading above a link group, a heading only where configured", () => {
    const html = footer({
      blocks: [
        "navigation",
        { kind: "text", textKey: "footer.nav.label" },
        "themeSwitch",
        "copyright",
      ],
      navigation: {
        groups: [{ kind: "legal", headingKey: "legal.privacy.title" }, { kind: "shopPages" }],
      },
    });
    expect(html).toMatch(
      /<nav aria-label="§footer\.nav\.label"><h2 class="[^"]*text-sm[^"]*">§legal\.privacy\.title<\/h2><ul><li><a href="\/en\/legal\/privacy">/,
    );
    // No start padding: the lists cancel their links' `px-2` (`-ms-2` in globals.css), so the heading and the link text line up.
    expect(html).not.toMatch(/<h2 class="[^"]*\bpx-2\b/);
    expect(html.match(/<h2/g)).toHaveLength(1);
    expect(html).toContain("</nav><p>§footer.nav.label</p><form");
    expect(() => footer({ blocks: ["copyright"], navigation: { groups: [] } })).toThrow(
      /config\/footer\.ts is invalid: footer block "themeSwitch" is missing/,
    );
  });
});

describe("SiteHeader: the picker display and the theme control (round 4)", () => {
  const tree: NavigationCategory[] = [
    {
      slug: "shoes",
      name: "§cat-shoes",
      children: [
        { slug: "boots", name: "§cat-boots" },
        { slug: "sandals", name: "§cat-sandals" },
      ],
    },
    { slug: "hats", name: "§cat-hats" },
  ];
  const picker: HeaderConfig = {
    blocks: ["menu", "logo", "navigation", "search", "controls"],
    controls: ["language", "theme", "cart", "account"],
    navigation: {
      display: "picker",
      categoryLimit: 6,
      links: [{ labelKey: "nav.catalog", href: "/catalog" }],
    },
  };

  it.each(["uk", "en"] as const)(
    "marks the %s desktop row and menu links on a catalog query page",
    (locale) => {
      const config: HeaderConfig = {
        ...picker,
        navigation: { ...picker.navigation, display: "row" },
      };
      const href = `/${locale}/catalog`;
      const html = header(config, true, tree, { locale, url: `${href}?page=2` });
      expect(currentPageLinks(html)).toEqual([
        { href, className: "fk-menu-item" },
        { href, className: "fk-nav-link" },
      ]);
    },
  );

  it.each([
    ["/en/catalog?brand=demo", "/en/catalog", 2],
    ["/en/c/shoes", "/en/c/shoes", 2],
    ["/en/c/boots", "/en/c/boots", 1],
    ["/en/c/shoes/boots", null, 0],
    ["/en/p/shoes", null, 0],
    ["/uk/catalog", null, 0],
  ] as const)(
    "marks only exact localized destinations in the picker and menu for %s",
    (url, href, count) => {
      expect(currentPageLinks(header(picker, true, tree, { url }))).toEqual(
        Array.from({ length: count }, () => ({ href, className: "fk-menu-item" })),
      );
    },
  );

  it.each([
    ["/catalog/", "/en/catalog"],
    ["/catalog?sort=price", "/en/catalog"],
    ["/catalog#x", "/en/catalog"],
    ["/c/взуття", "/en/c/взуття"],
    ["/", "/en/"],
  ])("marks configured link %s as current at %s", (href, url) => {
    const config: HeaderConfig = {
      ...picker,
      navigation: { ...picker.navigation, links: [{ labelKey: "nav.catalog", href }] },
    };
    expect(currentPageLinks(header(config, true, tree, { url }))).toHaveLength(2);
  });

  it("renders the phone menu in the menu's place and the picker, named by its visible text, after the logo (owner's decision 2026-11-15)", () => {
    const html = header(picker, true, tree);
    // The top-level links twice (the phone menu and the picker; one of them is `display: none` at every width, as in the
    // `row` display), the children once (only the picker shows them), one landmark per copy.
    expect(html.match(/§cat-shoes/g)).toHaveLength(2);
    expect(html.match(/§cat-boots/g)).toHaveLength(1);
    expect(html.match(/<nav aria-label="§nav\.main\.label"/g)).toHaveLength(2);
    expect(html).not.toContain(markers.navigation);
    const menu = html.indexOf('aria-label="§nav.menu"');
    const logo = html.indexOf(markers.logo);
    const categories = html.indexOf("§nav.categories");
    expect(menu).toBeGreaterThan(-1);
    expect(menu).toBeLessThan(logo);
    expect(logo).toBeLessThan(categories);
    expect(categories).toBeLessThan(html.indexOf("fk-header-end"));
    // No aria-label on the picker's summary: its text names it; the whole disclosure is hidden below `xl`.
    expect(html).toMatch(
      /<details class="group relative shrink-0 max-xl:hidden xl:static"><summary role="button" aria-expanded="false" class="fk-header-button"><span>§nav\.categories<\/span>/,
    );
    expect(html).toContain(
      '<ul class="fk-picker"><li><a class="fk-menu-item" href="/en/c/shoes">§cat-shoes</a><ul><li><a class="fk-menu-item" href="/en/c/boots">§cat-boots</a></li>',
    );
    expect(html).toContain(
      '<ul class="fk-picker-links"><li><a class="fk-menu-item" href="/en/catalog">§nav.catalog</a></li></ul>',
    );
    expect(html).not.toContain('role="menu');
  });

  it("renders the theme control as a toggle (two buttons, CSS shows one) with the no-script form, and its phone copy as rows", () => {
    const html = header(picker, true, tree);
    const control = html.slice(html.indexOf('class="fk-theme-control max-sm:hidden"'));
    expect(control).toMatch(
      /^class="fk-theme-control max-sm:hidden" action="\/theme" method="post">/,
    );
    // The sun names the switch to dark, the moon the switch to light; no aria-pressed (the name says what a click does).
    expect(control).toMatch(
      /<button type="submit" value="dark" aria-label="§theme\.toDark" class="fk-header-button fk-light-only" name="mode"><svg[^>]*class="fk-icon"><circle/,
    );
    expect(control).toMatch(
      /<button type="submit" value="light" aria-label="§theme\.toLight" class="fk-header-button fk-dark-only" name="mode"><svg[^>]*class="fk-icon"><path/,
    );
    expect(html).not.toContain("aria-pressed");
    expect(html).not.toContain("§theme.label");
    // Two forms in all: the control's and the copy in the menu's panel (`sm:hidden`), whose rows show the names as text.
    expect(html.match(/action="\/theme"/g)).toHaveLength(2);
    expect(html.indexOf('class="fk-menu-theme"')).toBeLessThan(html.indexOf("fk-header-end"));
    const menuCopy = html.slice(
      html.indexOf('class="fk-menu-theme"'),
      html.indexOf("fk-header-end"),
    );
    expect(menuCopy).toMatch(
      /value="dark" class="fk-theme-row fk-light-only" name="mode"><svg.*?<\/svg>§theme\.toDark<\/button>/,
    );
    expect(menuCopy).toMatch(
      /value="light" class="fk-theme-row fk-dark-only" name="mode"><svg.*?<\/svg>§theme\.toLight<\/button>/,
    );
  });

  it("keeps the theme control on a phone when the header has no menu", () => {
    const html = header({ ...picker, blocks: ["logo", "search", "controls"] }, true, tree);
    expect(html).toContain('<form class="fk-theme-control" action="/theme" method="post">');
    expect(html).not.toContain("fk-menu-theme");
    expect(html.match(/action="\/theme"/g)).toHaveLength(1);
  });

  it("keeps every text a message", () => {
    const html = header(picker, true, tree);
    expect(leftoverText(html)).toBe("");
    for (const value of textAttributes(html)) expect(value.startsWith("§"), value).toBe(true);
  });
});

describe("SiteFooter: the columns layout (round 4)", () => {
  const columns: FooterConfig = {
    layout: "columns",
    blocks: ["navigation", { kind: "text", textKey: "site.description" }, "contacts", "copyright"],
    navigation: {
      groups: [
        { kind: "shopPages" },
        { kind: "legal" },
        {
          kind: "links",
          headingKey: "footer.nav.label",
          links: [{ labelKey: "nav.catalog", href: "/catalog" }],
        },
      ],
    },
  };
  const noContacts = contactsView({
    phones: [],
    email: null,
    addressKey: null,
    hoursKey: null,
    links: [],
    mapHref: null,
  });

  it("makes each link group a navigation named by its visible heading, the contacts a column, the rest a bottom row", () => {
    const html = footer(columns, undefined, true, true);
    expect(html).toContain(
      '<div class="fk-footer-grid"><nav aria-labelledby="footer-group-1"><h2 id="footer-group-1">§footer.group.shop</h2><ul><li><a href="/en/faq">',
    );
    expect(html).toContain(
      '<nav aria-labelledby="footer-group-2"><h2 id="footer-group-2">§footer.group.legal</h2>',
    );
    expect(html).toContain(
      '<nav aria-labelledby="footer-group-3"><h2 id="footer-group-3">§footer.nav.label</h2>',
    );
    expect(html).toContain("<div><h2>§footer.group.contacts</h2><address>");
    expect(html).toContain(
      '<div class="fk-footer-bottom"><p>§site.description</p><p>§footer.copyright</p><p>§footer.powered</p></div>',
    );
    expect(html).not.toContain("fk-theme-form");
    expect(html.match(/<nav/g)).toHaveLength(3);
  });

  it("leaves out the grid with no column, and the contacts column without a phone or an email", () => {
    const html = renderToStaticMarkup(
      <SiteFooter
        locale="en"
        t={t}
        year={2026}
        showThemeSwitch
        themeInHeader
        shopLinks={[]}
        contacts={noContacts}
        config={{
          layout: "columns",
          blocks: ["contacts", "copyright"],
          navigation: { groups: [] },
        }}
      />,
    );
    expect(html).not.toContain("fk-footer-grid");
    expect(html).not.toContain("<h2");
    expect(html).toContain('<div class="fk-footer-bottom"><p>§footer.copyright</p>');
  });

  it("draws the inverse tone as a dark-scoped band in both layouts, and adds nothing for the page tone", () => {
    const inverse = footer({ ...columns, tone: "inverse" }, undefined, true, true);
    expect(inverse).toContain(
      '<footer class="fk-site-footer fk-site-footer-inverse" data-theme="dark"><div class="mx-auto w-full max-w-6xl px-4 fk-footer-columns">',
    );
    const stacked = footer(
      { ...columns, layout: "stack", tone: "inverse", navigation: { groups: [{ kind: "legal" }] } },
      undefined,
      true,
      true,
    );
    expect(stacked).toContain(
      '<footer class="fk-site-footer fk-site-footer-inverse" data-theme="dark">',
    );
    for (const config of [columns, { ...columns, tone: "page" as const }]) {
      const html = footer(config, undefined, true, true);
      expect(html).toContain('<footer class="fk-site-footer">');
      expect(html).not.toContain("data-theme");
    }
    // Only the element's attributes differ: the content is the same in both tones.
    expect(inverse.replace(' fk-site-footer-inverse" data-theme="dark"', '"')).toBe(
      footer(columns, undefined, true, true),
    );
  });

  it("keeps a theme switch a fork still lists, in the bottom row", () => {
    const html = footer({ ...columns, blocks: [...columns.blocks, "themeSwitch"] });
    expect(html.indexOf("fk-footer-bottom")).toBeLessThan(html.indexOf('class="fk-theme-form"'));
  });

  it("refuses an own group without a heading at render", () => {
    const own = { kind: "links", links: [{ labelKey: "nav.catalog", href: "/catalog" }] } as const;
    expect(() =>
      footer({ ...columns, navigation: { groups: [own] } }, undefined, true, true),
    ).toThrow(/needs a headingKey in the columns layout/);
  });

  it("keeps every text a message (the phone is the shop's data)", () => {
    const html = footer(columns, undefined, true, true);
    expect(leftoverText(html.replace(/<address>.*?<\/address>/, ""))).toBe("");
    for (const value of textAttributes(html)) expect(value.startsWith("§"), value).toBe(true);
  });
});
