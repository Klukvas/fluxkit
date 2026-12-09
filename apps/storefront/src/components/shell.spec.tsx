import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator, locales } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { messagesByLocale } from "../messages";
import { headerConfig } from "../config/header";
import { MAIN_CONTENT_ID } from "../layout/navigation";
import { AccountLinkView, SignOutItemView } from "./account-link";
import { CartBadgeView } from "./cart-badge";
import { LocaleSwitcherView } from "./locale-switcher";
import { SiteShell } from "./site-shell";
import { ErrorView, LoadingView, NotFoundView } from "./status-views";
import { linkButton, secondaryLinkButton } from "./styles";
import { customer } from "../lib/test-fixtures";
import { findElements, leftoverText, sentinelTranslator, textAttributes } from "./test-helpers";

// Independent of what a fork puts in `config/slots.tsx` (plan S1), `config/header.ts` and `config/footer.ts` (plan L3): this
// spec checks the template's own frame (its landmarks, links and size caps), so those files are the template defaults here
// (`test-support/template-defaults.ts`). Where the slots render, and that empty slots add nothing, is `slot-places.spec.tsx`;
// other header and footer configs, `header-footer-config.spec.tsx`; filled ones, the fork run (`vitest.brand-fork.config.ts`).
vi.mock("../config/slots", () => import("../test-support/template-defaults"));
vi.mock("../config/header", () => import("../test-support/template-defaults"));
vi.mock("../config/footer", () => import("../test-support/template-defaults"));

const { uk, en } = messagesByLocale;

const t = sentinelTranslator();
/** What the client islands read through the provider: every message is its own sentinel. */
const sentinelMessages = Object.fromEntries(Object.keys(uk).map((key) => [key, `§${key}`]));
const categories = [
  { slug: "shoes", name: "§cat-shoes" },
  { slug: "a b/c", name: "§cat-odd" },
];

function renderShell(children = "§child") {
  return renderToStaticMarkup(
    <SiteShell
      locale="uk"
      messages={sentinelMessages}
      t={t}
      categories={categories}
      searchEnabled={false}
      year={2026}
    >
      {children}
    </SiteShell>,
  );
}

describe("SiteShell landmarks and accessibility", () => {
  const html = renderShell();

  it("puts the skip link first, pointing at the main element", () => {
    expect(html.startsWith('<a href="#main-content"')).toBe(true);
    expect(html).toContain(`<main id="${MAIN_CONTENT_ID}" tabindex="-1"`);
    expect(MAIN_CONTENT_ID).toBe("main-content");
    expect(html).toContain("§skip.content");
    // The skip link is visible on focus only, by the ui component's own classes.
    expect(
      html.match(/<a [^>]*href="#main-content"[^>]*class="[^"]*focus:not-sr-only/),
    ).not.toBeNull();
  });

  it("has header, main and footer landmarks, once each, in order", () => {
    for (const tag of ["header", "main", "footer"]) {
      expect(html.match(new RegExp(`<${tag}[ >]`, "g"))?.length, tag).toBe(1);
    }
    expect(html.indexOf("<header")).toBeLessThan(html.indexOf("<main"));
    expect(html.indexOf("<main")).toBeLessThan(html.indexOf("<footer"));
  });

  it("labels every navigation landmark", () => {
    const navs = html.match(/<nav[^>]*>/g) ?? [];
    // main TWICE (the phone menu below `xl`, the "Categories" picker from `xl`; one of them is `display: none` at every width,
    // 2026-11-15), locale switcher in the row and phone menu, the footer's two link groups (each named by its
    // visible heading)
    expect(navs).toHaveLength(6);
    for (const nav of navs) expect(nav).toMatch(/aria-label="§[^"]+"|aria-labelledby="[^"]+"/);
    const mains = navs.filter((nav) => nav.includes('aria-label="§nav.main.label"'));
    expect(mains).toHaveLength(2);
    // The menu button is named "Menu" (below `xl`), the picker's summary by its text "Categories" (from `xl`), after the logo.
    expect(html).toMatch(
      /<details class="group relative shrink-0 xl:hidden"><summary role="button" aria-expanded="false" aria-label="§nav\.menu".*?class="fk-logo".*?<details class="group relative shrink-0 max-xl:hidden xl:static"><summary role="button" aria-expanded="false" class="fk-header-button"><span>§nav\.categories<\/span>/,
    );
    expect(html).toContain('aria-label="§locale.switcher.label"');
    for (const nav of navs.filter((tag) => tag.includes("aria-labelledby"))) {
      const id = /aria-labelledby="([^"]+)"/.exec(nav)?.[1] ?? "";
      expect(html).toMatch(new RegExp(`<h2 id="${id}">§footer\\.group\\.[a-z]+</h2>`));
    }
  });

  it("links categories (slug encoded) before the configured links, and the logo to the locale's home", () => {
    expect(html).toContain('href="/uk/c/shoes"');
    expect(html).toContain('href="/uk/c/a%20b%2Fc"');
    expect(html.indexOf("§cat-shoes")).toBeLessThan(html.indexOf("§nav.catalog"));
    expect(html).toContain('<a class="');
    expect(html).toContain('href="/uk"');
  });

  it("renders without categories when the API could not be read", () => {
    const degraded = renderToStaticMarkup(
      <SiteShell
        locale="en"
        messages={sentinelMessages}
        t={t}
        categories={null}
        searchEnabled={false}
        year={2026}
      >
        §child
      </SiteShell>,
    );
    expect(degraded).toContain("§nav.catalog");
    expect(degraded).toContain('href="/en/catalog"');
    expect(degraded).toContain("<main");
  });

  it("contains no hardcoded user-facing text or attribute text", () => {
    // The footer's phone and email are the shop's data from `config/contacts.ts` (repair batch 2), not words.
    const withoutContacts = html.replace(/<address>.*?<\/address>/, "");
    expect(withoutContacts).not.toBe(html);
    expect(leftoverText(withoutContacts)).toBe("");
    for (const value of textAttributes(html)) expect(value.startsWith("§"), value).toBe(true);
  });

  it("shows the copyright with year and name placeholders through the translator", () => {
    expect(html).toContain("§footer.copyright");
    expect(html).toContain("§footer.powered");
  });
});

describe("header and footer size (a loose sanity cap, ADR 0048)", () => {
  // Not the guard of the first HTML any more. Until ADR 0048 the pages that must work without a script sat under a
  // `loading.tsx`, and React 19.3 moved them out of place (a hidden segment only a script puts back) once the HTML before them
  // passed 12 800 bytes (`progressiveChunkSize`), so these tests pinned the header under 3 700 and the footer under 1 400
  // bytes. Those pages now render inside the shell (no loading view above them, `route-structure.spec.ts`), so the size of
  // the header and footer cannot hide them. The real guards are the e2e tests `pre-hydration-forms` (uk and en) and
  // `first-html` (the raw HTML: the form is not in a hidden segment and no loading view precedes it). These caps only catch
  // a runaway header or footer (every page carries them); a client fork may raise them with a reason.
  it("keeps the header under 9 000 bytes", () => {
    // Four children each (the demo seed has up to four): the `picker` display shows them (round 4).
    const longNames = Array.from({ length: headerConfig.navigation.categoryLimit }, (_, index) => ({
      slug: `category-${String(index)}`,
      name: `§Category name ${String(index)}`,
      children: Array.from({ length: 4 }, (_, child) => ({
        slug: `category-${String(index)}-${String(child)}`,
        name: `§Subcategory name ${String(index)}.${String(child)}`,
      })),
    }));
    const html = renderToStaticMarkup(
      <SiteShell
        locale="uk"
        messages={sentinelMessages}
        t={t}
        categories={longNames}
        searchEnabled={false}
        year={2026}
      >
        §child
      </SiteShell>,
    );
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    // 3 427 bytes on 2026-11-05 (six categories, no search box); 6 969 on 2026-11-13 (round 4: the picker with four children
    // each, the theme control and its phone copy); 2026-11-15, the picker after the logo (the phone menu is its own copy of the
    // top-level links again, as in the `row` display): 7 707 here, 8 008 in the brand-fork run, so the cap went from 8 000 to
    // 9 000 (plan 2026-11-15-header-categories-position.md; the e2e `first-html` and `pre-hydration-forms` are the real guards).
    expect(new TextEncoder().encode(header).length).toBeLessThan(9000);
  });

  it("uses the legal page titles for the footer links with real messages", () => {
    const html = renderToStaticMarkup(
      <SiteShell
        locale="en"
        messages={en}
        t={createTranslator(en, "en")}
        categories={null}
        searchEnabled={false}
        year={2026}
      >
        Page
      </SiteShell>,
    );
    const footer = html.slice(html.indexOf("<footer"), html.indexOf("</footer>"));
    for (const [slug, title] of [
      ["privacy", "Privacy policy"],
      ["terms", "Terms of sale"],
      ["cookies", "Cookie policy"],
    ]) {
      expect(footer).toContain(`<a href="/en/legal/${slug}">${title}</a>`);
    }
  });

  it("keeps the footer under 4 000 bytes", () => {
    const html = renderToStaticMarkup(
      <SiteShell
        locale="uk"
        messages={sentinelMessages}
        t={t}
        categories={null}
        searchEnabled={false}
        year={2026}
      >
        §child
      </SiteShell>,
    );
    const footer = html.slice(html.indexOf("<footer"), html.indexOf("</footer>"));
    expect(footer).toContain('class="fk-footer-grid"');
    // 1 377 bytes on 2026-11-06 (shop pages, legal pages, contacts, theme switch); round 4 moved the switch to the header
    // and added the column headings: 1 075 bytes on 2026-11-13.
    expect(new TextEncoder().encode(footer).length).toBeLessThan(4000);
  });
});

describe("header islands", () => {
  it("shows the cart as an icon with a count badge only above 0, a spoken count, and a fixed slot (no layout shift)", () => {
    const slot = (state: Parameters<typeof CartBadgeView>[0]["state"]) =>
      renderToStaticMarkup(<CartBadgeView state={state} t={t} locale="uk" />);
    const loading = slot({ status: "loading" });
    const ready = slot({ status: "ready", count: 3 });
    const zero = slot({ status: "ready", count: 0 });
    const many = slot({ status: "ready", count: 150 });
    const failed = slot({ status: "error" });
    for (const html of [loading, ready, zero, failed, many]) {
      // The 44 px slot (`.fk-header-button`: min-h-11 min-w-11 in app/globals.css) in every state.
      expect(html).toContain(`class="fk-header-button"`);
      expect(html).toContain('href="/uk/cart"');
      expect(html).toContain("§nav.cart");
      expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
      expect(html).toContain('aria-live="polite"');
    }
    const badge =
      /<span aria-hidden="true" class="[^"]*bg-danger[^"]*text-danger-foreground[^"]*">([^<]*)<\/span>/;
    expect(ready.match(badge)?.[1]).toBe("3");
    expect(zero).not.toMatch(badge);
    expect(zero).not.toContain("bg-danger");
    expect(loading).not.toContain("bg-danger");
    expect(failed).not.toContain("bg-danger");
    expect(many.match(badge)?.[1]).toBe("§nav.cart.overflow");
    expect(many).toContain("§nav.cart.items:150");
    expect(loading).toContain("§nav.cart.loading");
    expect(ready).toContain("§nav.cart.items:3");
    expect(zero).toContain("§nav.cart.items:0");
    expect(failed).not.toContain("§nav.cart.items");
    expect(failed).not.toContain("§nav.cart.loading");
    for (const html of [loading, ready, zero, failed]) expect(leftoverText(html)).toBe("");
  });

  it("gives the account icon a menu: sign in and register for a guest, the account pages and sign out for a customer", () => {
    const slot = (state: Parameters<typeof AccountLinkView>[0]["state"], signOut?: string) =>
      renderToStaticMarkup(
        <AccountLinkView state={state} t={t} locale="en" signOut={signOut ?? null} />,
      );
    const guest = slot({ status: "guest" });
    expect(guest).toMatch(
      /<details[^>]*><summary role="button" aria-expanded="false" aria-label="§nav\.account\.menu"/,
    );
    expect(guest).toContain('href="/en/account/login"');
    expect(guest).toContain("§nav.account.signIn");
    expect(guest).toContain('href="/en/account/register"');
    expect(guest).toContain("§nav.account.register");
    expect(guest).not.toContain('href="/en/account/orders"');
    const signedIn = slot({ status: "signedIn", customer: customer() }, "§sign-out-item");
    expect(signedIn).toMatch(
      /<summary role="button" aria-expanded="false" aria-label="§nav\.account\.named"/,
    );
    for (const [href, key] of [
      ["/en/account", "§nav.account.overview"],
      ["/en/account/orders", "§nav.account.orders"],
      ["/en/account/profile", "§nav.account.profile"],
      ["/en/account/data", "§nav.account.privacy"],
    ]) {
      expect(signedIn).toContain(`href="${href}"`);
      expect(signedIn).toContain(key);
    }
    const nameless = slot({
      status: "signedIn",
      customer: customer({ firstName: null, lastName: null }),
    });
    expect(nameless).toContain('aria-label="§nav.account.account"');
    expect(nameless).toContain('href="/en/account/orders"');
    expect(nameless).not.toContain("§nav.account.named");
    expect(signedIn).toContain("§sign-out-item");
    expect(signedIn).not.toContain('href="/en/account/login"');
    expect(slot({ status: "error" })).toContain('href="/en/account"');
    expect(slot({ status: "error" })).toContain('aria-label="§nav.account.account"');
    const loading = slot({ status: "loading" });
    expect(loading).toContain("§nav.account.loading");
    expect(loading).not.toContain("<a ");
    expect(loading).not.toContain("<details");
    for (const html of [guest, signedIn]) expect(html).toContain(`class="fk-header-button"`);
    // The same 44 x 44 slot as the control that replaces it (`.fk-header-slot`, checked in `globals-css.spec.ts`).
    expect(loading).toContain('class="fk-header-slot ');
  });

  it("signs out from the account menu with a busy state and shows a failed sign-out as an alert", () => {
    const onLogout = vi.fn();
    const idle = SignOutItemView({ t, pending: false, failure: null, onLogout });
    const [button] = findElements(idle, (candidate) => candidate.type === "button");
    (button?.props.onClick as () => void)();
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(idle)).toContain("§account.logout");
    const busy = renderToStaticMarkup(
      <SignOutItemView t={t} pending failure={null} onLogout={onLogout} />,
    );
    expect(busy).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"/);
    expect(busy).toContain("§account.logout.pending");
    const failed = renderToStaticMarkup(
      <SignOutItemView
        t={t}
        pending={false}
        failure={{
          messageKey: "errors.network",
          status: null,
          code: null,
          retryAfterSeconds: null,
          fieldErrors: [],
        }}
        onLogout={onLogout}
      />,
    );
    expect(failed).toMatch(/role="alert"[^>]*>§errors\.network/);
  });

  it("shows the customer's first name as plain text, never as markup", () => {
    const real = createTranslator(en, "en");
    const hostile = customer({
      firstName: '<img src=x onerror="alert(1)"><script>alert(2)</script>',
    });
    const html = renderToStaticMarkup(
      <AccountLinkView state={{ status: "signedIn", customer: hostile }} t={real} locale="en" />,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("truncate");
  });

  it("switches locale on the same page, keeps the query, marks the current locale", () => {
    const html = renderToStaticMarkup(
      <LocaleSwitcherView locale="uk" t={t} pathname="/uk/catalog" search="?page=2" />,
    );
    // A dropdown (owner request 2026-11-02): the summary is named "Site language: <name>", flags are decoration only.
    expect(html).toMatch(
      /<details[^>]*><summary role="button" aria-expanded="false" aria-label="§locale\.switcher\.current"/,
    );
    expect(html).toContain("§locale.short.uk");
    expect(html).toMatch(/<span aria-hidden="true" class="fk-flag fk-flag-ua"><\/span>/);
    expect(html).toMatch(/<span aria-hidden="true" class="fk-flag fk-flag-gb"><\/span>/);
    expect(html).toMatch(/<span lang="uk" aria-current="true"/);
    expect(html).toContain('href="/en/catalog?page=2"');
    expect(html).toContain('hrefLang="en"');
    expect(html).not.toContain('href="/uk/catalog');
    expect(html).toContain("§locale.name.uk");
    expect(html).toContain("§locale.name.en");
    expect(locales).toEqual(["uk", "en"]);
  });

  it("keeps the fragment of the page (the guest order token) in the other locale's link, after the query", () => {
    const html = renderToStaticMarkup(
      <LocaleSwitcherView
        locale="uk"
        t={t}
        pathname="/uk/order/7K3M-9QX2"
        search=""
        hash="#t=AbCdEfGhIjKlMnOpQrSt"
      />,
    );
    expect(html).toContain('href="/en/order/7K3M-9QX2#t=AbCdEfGhIjKlMnOpQrSt"');
  });

  it("renders no fragment on the server: the island reads location.hash only in the browser", () => {
    const island = readFileSync(join(import.meta.dirname, "locale-switcher.tsx"), "utf8");
    // The hash starts unknown (server render and hydration) and is read inside an effect only.
    expect(island).toContain("useState<string | null>(null)");
    expect(island).toMatch(
      /useEffect\(\(\) => \{\s*const read = \(\) => setHash\(window\.location\.hash\)/,
    );
    expect(island.match(/window\.location\.hash/g)).toHaveLength(1);
  });
});

describe("status views", () => {
  it("renders the error state with a retry button, a home link and the digest only", () => {
    let retried = false;
    const html = renderToStaticMarkup(
      <ErrorView t={t} digest="d123" homeHref="/uk" onRetry={() => (retried = true)} />,
    );
    expect(retried).toBe(false);
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toContain("§error.title");
    expect(html).toContain("§error.retry");
    expect(html).toContain('<button type="button"');
    expect(html).toContain('href="/uk"');
    expect(html).toContain("§error.reference");
    expect(leftoverText(html)).toBe("");
    expect(
      renderToStaticMarkup(
        <ErrorView t={t} digest={undefined} homeHref="/uk" onRetry={() => {}} />,
      ),
    ).not.toContain("§error.reference");
  });

  it("renders the not-found and loading states from messages", () => {
    const notFound = renderToStaticMarkup(
      <NotFoundView t={t} homeHref="/en" catalogHref="/en/catalog" />,
    );
    expect(notFound).toContain("§notFound.title");
    // Its own page title (the layout's generateMetadata title is the generic site title): React hoists <title> to the head.
    expect(notFound).toMatch(/<title>[^<]*§seo\.pageTitle[^<]*<\/title>/);
    expect(notFound).toContain('href="/en"');
    expect(leftoverText(notFound)).toBe("");
    // Home stays the one primary action; the catalog is the secondary way on, after it in one row.
    expect(notFound).toContain(
      `<div class="mt-2 flex flex-wrap gap-3"><a class="${linkButton}" href="/en">§notFound.home</a><a class="${secondaryLinkButton}" href="/en/catalog">§notFound.catalog</a></div>`,
    );
    const loading = renderToStaticMarkup(<LoadingView t={t} />);
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('role="status"');
    expect(loading).toContain("§loading.page");
    expect(leftoverText(loading)).toBe("");
  });
});
