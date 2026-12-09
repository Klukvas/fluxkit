"use client";

import { Breadcrumbs, Container, type Locale, type Translator } from "@fluxkit/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { accountLinks, currentAccountLink } from "../layout/navigation";
import { accountTrail } from "../lib/account-trail";
import { localizedHref } from "../lib/locale-path";
import { useI18n } from "./i18n-provider";
import { focusRing } from "./styles";

/** The scroll offset that centres an item in a sideways-scrolling row, kept inside the row's scroll range. */
export function centredScrollLeft({
  rowWidth,
  contentWidth,
  itemLeft,
  itemWidth,
}: {
  rowWidth: number;
  contentWidth: number;
  itemLeft: number;
  itemWidth: number;
}): number {
  const centred = itemLeft - (rowWidth - itemWidth) / 2;
  return Math.max(0, Math.min(centred, contentWidth - rowWidth));
}

/**
 * The account pages' own menu (owner decision 2026-11-02): a labelled `nav` of links with `aria-current="page"` on the
 * current section. From `lg` a vertical side menu beside the page; below it a row of tabs above the page that scrolls
 * sideways when it does not fit. They navigate, so they are links, not ARIA tabs.
 */
export function AccountNavView({
  t,
  locale,
  current,
}: {
  t: Translator;
  locale: Locale;
  /** The locale-less href of the current section, `null` for none. */
  current: string | null;
}) {
  const row = useRef<HTMLUListElement>(null);
  // Phone tab row: the current tab may start off screen (the 4th or 5th section at 375 px). Scroll the row only, never the
  // page (no `scrollIntoView`), and instantly; the `lg` side menu does not overflow, so it is left alone.
  useEffect(() => {
    const list = row.current;
    if (list === null || list.scrollWidth <= list.clientWidth) return;
    const link = list.querySelector<HTMLElement>('[aria-current="page"]');
    if (link === null) return;
    list.scrollLeft = centredScrollLeft({
      rowWidth: list.clientWidth,
      contentWidth: list.scrollWidth,
      itemLeft: link.offsetLeft,
      itemWidth: link.offsetWidth,
    });
  }, [current]);
  return (
    <nav aria-label={t("nav.account.sections")}>
      <ul
        ref={row}
        className="relative -mx-4 flex gap-1 overflow-x-auto border-b border-border px-4 lg:mx-0 lg:flex-col lg:border-b-0 lg:px-0"
      >
        {accountLinks.map((link) => {
          const isCurrent = link.href === current;
          return (
            <li key={link.href} className="shrink-0">
              <Link
                href={localizedHref(locale, link.href)}
                {...(isCurrent ? { "aria-current": "page" as const } : {})}
                className={`flex min-h-11 items-center whitespace-nowrap px-3 font-medium ${focusRing} ${
                  isCurrent
                    ? "border-b-2 border-primary text-foreground lg:rounded-control lg:border-b-0 lg:bg-muted"
                    : "border-b-2 border-transparent text-muted-foreground hover:text-foreground lg:rounded-control lg:border-b-0 lg:hover:bg-muted"
                }`}
              >
                {t(link.labelKey)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The account pages' breadcrumbs (review recommendation 3) from `accountTrail`; nothing for a path outside the account. */
export function AccountBreadcrumbsView({
  t,
  locale,
  pathname,
}: {
  t: Translator;
  locale: Locale;
  /** Locale-less path of the page. */
  pathname: string;
}) {
  const trail = accountTrail(pathname);
  if (trail.length === 0) return null;
  return (
    <Breadcrumbs
      label={t("breadcrumbs.label")}
      items={trail.map((crumb) => ({
        label: crumb.labelKey === undefined ? (crumb.label ?? "") : t(crumb.labelKey),
        ...(crumb.href === undefined ? {} : { href: localizedHref(locale, crumb.href) }),
      }))}
    />
  );
}

/** The breadcrumbs above, and the side menu (desktop) or tab row (phone) next to, a signed-in account page. */
export function AccountLayoutView({
  nav,
  breadcrumbs = null,
  children,
}: {
  nav: ReactNode;
  breadcrumbs?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Container className="flex flex-col gap-6 py-8">
      {breadcrumbs}
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
        <div className="lg:w-56 lg:shrink-0">{nav}</div>
        <div className="flex min-w-0 flex-1 flex-col gap-6">{children}</div>
      </div>
    </Container>
  );
}

/** The page's path without the locale prefix. */
function useBarePath(locale: Locale): string {
  const pathname = usePathname() ?? "";
  const prefix = `/${locale}`;
  return pathname === prefix
    ? "/"
    : pathname.startsWith(`${prefix}/`)
      ? pathname.slice(prefix.length)
      : pathname;
}

export function AccountNav() {
  const { locale, t } = useI18n();
  const bare = useBarePath(locale);
  return <AccountNavView t={t} locale={locale} current={currentAccountLink(bare)} />;
}

export function AccountBreadcrumbs() {
  const { locale, t } = useI18n();
  return <AccountBreadcrumbsView t={t} locale={locale} pathname={useBarePath(locale)} />;
}
