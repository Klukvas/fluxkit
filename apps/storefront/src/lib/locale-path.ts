import { isLocale, type Locale } from "@fluxkit/ui";

/** The pages of emailed links: they take the token out of the address bar, so no link may carry it on (email plan step 10). */
const LINK_PAGE = /^account\/(reset-password|verify-email)$/;

/**
 * The same page in another locale: swaps the first path segment and keeps the rest, the query and the fragment. The
 * fragment is known only in the browser (`location.hash`, never sent to a server); on the guest order page it holds the
 * access token, which must survive a language change. The reset-password and verify-email pages are the exception: their
 * token is removed from the address bar on load and must not live on in a link, so a language change there needs the
 * emailed link again.
 */
export function switchLocalePath(pathname: string, target: Locale, search = "", hash = ""): string {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const [first, ...rest] = segments;
  if (first === undefined || !isLocale(first)) return `/${target}`;
  const path = [target, ...rest].join("/");
  const query = search === "?" ? "" : search;
  const fragment =
    hash.startsWith("#") && hash.length > 1 && !LINK_PAGE.test(rest.join("/")) ? hash : "";
  return `/${path}${query}${fragment}`;
}

/**
 * Whether a link target from a layout config (`src/layout/navigation.ts`, `config/header.ts`, `config/footer.ts`) is a plain
 * storefront path: starting with one `/`, no scheme, no `//`, no backslash and no dot segments, so a config entry can never
 * become an external or odd URL.
 */
export function isPlainStorefrontPath(href: string): boolean {
  return (
    href.startsWith("/") &&
    !href.startsWith("//") &&
    !href.includes("\\") &&
    !/(^|\/)\.\.?(\/|$)/.test(href)
  );
}

/** A link target from a layout config with the locale in front; anything but a plain storefront path throws. */
export function localizedHref(locale: Locale, href: string): string {
  if (!isPlainStorefrontPath(href)) {
    throw new RangeError(`"${href}" is not a plain storefront path.`);
  }
  return href === "/" ? `/${locale}` : `/${locale}${href}`;
}

function normalizedPathSegments(pathname: string): string[] {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return path.split("/").map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      // A malformed escape should not crash the header or prevent decoding the other segments.
      return segment;
    }
  });
}

/** Compare a browser pathname with a configured localized link, ignoring the link's query and fragment. */
export function isCurrentStorefrontPage(pathname: string | null, href: string): boolean {
  if (pathname === null) return false;
  const actual = normalizedPathSegments(pathname);
  const configured = normalizedPathSegments(href.split(/[?#]/, 1)[0] ?? "");
  // Keep the segment boundaries so an encoded slash cannot match a deeper route.
  return (
    actual.length === configured.length && actual.every((segment, i) => segment === configured[i])
  );
}
