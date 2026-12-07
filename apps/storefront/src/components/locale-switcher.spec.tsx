import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messagesByLocale } from "../messages";
import { I18nProvider } from "./i18n-provider";
import { LocaleSwitcher, LocaleSwitcherView, MenuLanguage } from "./locale-switcher";

const route = vi.hoisted(() => ({ suspend: false, pathname: "/uk/catalog" }));
vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useSearchParams: () => {
    if (route.suspend) throw new Promise(() => undefined);
    return new URLSearchParams("page=2&view=list");
  },
}));

afterEach(() => {
  route.suspend = false;
  route.pathname = "/uk/catalog";
});

describe("shared language links in the disclosure and phone menu", () => {
  const t = createTranslator(messagesByLocale.uk, "uk");
  for (const Component of [LocaleSwitcher, MenuLanguage]) {
    const render = () =>
      renderToStaticMarkup(
        <I18nProvider locale="uk" messages={messagesByLocale.uk}>
          <Component />
        </I18nProvider>,
      );

    it(`${Component.name} preserves the path and query with locale attributes and flags`, () => {
      const html = render();
      expect(html).toContain(`aria-label="${t("locale.switcher.label")}"`);
      expect(html).toContain('<span lang="uk" aria-current="true"');
      expect(html).toContain('<a lang="en" hrefLang="en" href="/en/catalog?page=2&amp;view=list"');
      expect(html).toContain('class="fk-flag fk-flag-ua"');
      expect(html).toContain('class="fk-flag fk-flag-gb"');
      expect(html).not.toContain("#");
    });

    it(`${Component.name} server fallback retains plain path links when search params suspend`, () => {
      route.suspend = true;
      const html = render();
      expect(html).toContain('<a lang="en" hrefLang="en" href="/en/catalog"');
      expect(html).toContain('<span lang="uk" aria-current="true"');
      expect(html).not.toContain("page=2");
    });

    for (const suspend of [false, true]) {
      it(`${Component.name} has no navigable guest-order target before reading the fragment (suspended: ${String(suspend)})`, () => {
        route.pathname = "/uk/order/DEMO-ORDER";
        route.suspend = suspend;
        const html = render();
        const target = html.match(/<a\b[^>]*lang="en"[^>]*>/)?.[0];
        expect(target).toBeDefined();
        expect(target).toContain('aria-disabled="true"');
        expect(target).not.toMatch(/\shref=/);
      });
    }
  }

  it.each(["", "#t=unit-test-only"])(
    "enables a guest-order target after reading hash %j",
    (hash) => {
      const html = renderToStaticMarkup(
        <LocaleSwitcherView
          locale="uk"
          t={t}
          pathname="/uk/order/DEMO-ORDER"
          search=""
          hash={hash}
        />,
      );
      expect(html).toContain(`href="/en/order/DEMO-ORDER${hash}"`);
      expect(html).not.toContain("aria-disabled");
    },
  );
});
