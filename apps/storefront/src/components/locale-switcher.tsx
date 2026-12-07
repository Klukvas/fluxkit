"use client";

import { locales, type Locale, type Translator } from "@fluxkit/ui";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { switchLocalePath } from "../lib/locale-path";
import { flagClass } from "../config/locale-flags";
import { HeaderDisclosure, menuItem } from "./header-menu";
import { useI18n } from "./i18n-provider";
import { ChevronDownIcon } from "./icons";

/**
 * A dropdown of the languages (owner request 2026-11-02): the summary shows the current language's flag and short name, the
 * panel each language with its flag and its name in its own language. The flags are decoration (`aria-hidden`, drawn by CSS);
 * the accessible name of the summary says "Site language: <name>". The current one is plain text with `aria-current`; the
 * others become ordinary links (not `next/link`): a language change should be a full page load, so `<html lang>`, the messages
 * and every island start from the new locale. Guest-order targets wait until the browser reads the access fragment.
 */
export function LocaleSwitcherView({
  locale,
  t,
  pathname,
  search,
  hash = null,
}: {
  locale: Locale;
  t: Translator;
  pathname: string;
  search: string;
  /** `null` until `location.hash` is read in the browser; never known to (or sent to) the server. */
  hash?: string | null;
}) {
  return (
    <LocaleMenuFrame locale={locale} t={t}>
      <LocaleListView locale={locale} t={t} pathname={pathname} search={search} hash={hash} />
    </LocaleMenuFrame>
  );
}

/**
 * The nav and the dropdown around the list. Kept OUTSIDE the list's Suspense boundary: the server renders the list without
 * the query (its fallback) and the browser swaps the list in, so a dropdown opened before hydration stays open (found by the
 * e2e language-switch scenario: a dropdown inside the boundary was replaced, closed, by the swap).
 */
function LocaleMenuFrame({
  locale,
  t,
  children,
  className,
}: {
  locale: Locale;
  t: Translator;
  children: ReactNode;
  className?: string;
}) {
  return (
    <nav aria-label={t("locale.switcher.label")} className={className}>
      <HeaderDisclosure
        label={t("locale.switcher.current", { name: t(`locale.name.${locale}`) })}
        summary={
          <>
            <span aria-hidden="true" className={flagClass(locale)} />
            <span aria-hidden="true" className="text-sm font-semibold max-sm:hidden">
              {t(`locale.short.${locale}`)}
            </span>
            <ChevronDownIcon className="fk-chevron" />
          </>
        }
      >
        {children}
      </HeaderDisclosure>
    </nav>
  );
}

function LocaleListView({
  locale,
  t,
  pathname,
  search,
  hash,
}: {
  locale: Locale;
  t: Translator;
  pathname: string;
  search: string;
  hash: string | null;
}) {
  // A plain guest-order link would lose access before hydration. Public pages still work without a script.
  const waitingForFragment = hash === null && /^\/[^/]+\/order\/[^/]+\/?$/.test(pathname);
  return (
    <ul className="flex flex-col">
      {locales.map((target) => (
        <li key={target}>
          {target === locale ? (
            <span lang={target} aria-current="true" className={`${menuItem} font-semibold`}>
              <span aria-hidden="true" className={flagClass(target)} />
              {t(`locale.name.${target}`)}
            </span>
          ) : (
            <a
              lang={target}
              hrefLang={target}
              href={
                waitingForFragment
                  ? undefined
                  : switchLocalePath(pathname, target, search, hash ?? "")
              }
              aria-disabled={waitingForFragment || undefined}
              tabIndex={waitingForFragment ? -1 : undefined}
              className={menuItem}
            >
              <span aria-hidden="true" className={flagClass(target)} />
              {t(`locale.name.${target}`)}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The URL fragment of the current page. It exists only in the browser: the server render (and the first client render, so
 * hydration matches) uses `null` until it is read after every commit of a new path or query (the app router has updated the
 * history entry by then) and on `hashchange`. Nothing sends it anywhere: it only becomes part of the switcher's links,
 * and a browser never sends a fragment with a request.
 */
function useLocationHash(pathname: string, query: string): string | null {
  const [hash, setHash] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [pathname, query]);
  return hash;
}

function WithSearch({ pathname }: { pathname: string }) {
  const { locale, t } = useI18n();
  const query = useSearchParams().toString();
  const hash = useLocationHash(pathname, query);
  return (
    <LocaleListView
      locale={locale}
      t={t}
      pathname={pathname}
      search={query === "" ? "" : `?${query}`}
      hash={hash}
    />
  );
}

/**
 * Keeps the page, the query string and the fragment (the guest order page keeps its token in the fragment, owner answer
 * 8): the links are plain `<a>`, so the browser loads the other locale's page and still sends no fragment to the server.
 */
function LocaleList() {
  const { locale, t } = useI18n();
  const pathname = usePathname() ?? `/${locale}`;
  return (
    <Suspense
      fallback={<LocaleListView locale={locale} t={t} pathname={pathname} search="" hash={null} />}
    >
      <WithSearch pathname={pathname} />
    </Suspense>
  );
}

/** The same language links in the phone menu, named without another disclosure; public links work without JavaScript. */
export function MenuLanguage() {
  const { t } = useI18n();
  return (
    <nav aria-label={t("locale.switcher.label")} className="fk-menu-language">
      <LocaleList />
    </nav>
  );
}

/** The row's disclosure; hidden below `sm` only when the header menu carries `MenuLanguage`. */
export function LocaleSwitcher({ languageInMenu = false }: { languageInMenu?: boolean }) {
  const { locale, t } = useI18n();
  return (
    <LocaleMenuFrame locale={locale} t={t} className={languageInMenu ? "max-sm:hidden" : undefined}>
      <LocaleList />
    </LocaleMenuFrame>
  );
}
