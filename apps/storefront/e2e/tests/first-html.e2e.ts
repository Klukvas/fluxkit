import { readLayoutShifts, watchLayoutShifts } from "../support/layout-shift.ts";
import { expect, test } from "../support/fixtures.ts";

/**
 * ADR 0048: the pages that must work before (or without) their script are in the FIRST HTML, not in a hidden segment that
 * only a script puts in place. React streams a page section separately (`<div hidden id="S:n">` plus an inline `$RC`
 * script) when a `loading.tsx` sits above the page and the page is not finished when the shell flushes, or when the HTML
 * before it passes 12 800 bytes (`progressiveChunkSize`). These checks read the raw HTML as the server sends it, so they
 * fail on either cause, whatever the size of the header and footer. `route-structure.spec.ts` keeps `loading.tsx` away from
 * these routes; this file proves the result. Each check also prints the byte sizes (`FIRST-HTML {...}`) for the ADR table.
 */

/**
 * Routes whose first HTML must hold a form of the page itself (not the header's search form). `route-structure.spec.ts`
 * reads this list and `SHELL_ROUTES` as text and fails when they drift from its `mustRenderBeforeHydration`: keep both as
 * plain arrays of string literals.
 */
const FORM_ROUTES = ["/account/login", "/account/register", "/account/forgot-password"];

/** The other routes of `route-structure.spec.ts` `mustRenderBeforeHydration`: their server shell must be inline too. */
const SHELL_ROUTES = [
  // The reset and verify pages read their token from the fragment: their form or status appears with the script.
  "/account/reset-password",
  "/account/verify-email",
  "/cart",
  "/checkout",
  "/legal/privacy",
  "/legal/terms",
  "/legal/cookies",
  "/payment/return",
  "/order/1000",
];

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** Byte offset of `needle` in `html`, or -1. */
function byteOffset(html: string, needle: string | RegExp, from = 0): number {
  const index =
    typeof needle === "string" ? html.indexOf(needle, from) : html.slice(from).search(needle);
  if (index < 0) return -1;
  return bytes(html.slice(0, typeof needle === "string" ? index : from + index));
}

function between(html: string, start: string, end: string): string {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  return from < 0 || to < 0 ? "" : html.slice(from, to + end.length);
}

/**
 * A form of the page itself: not the header's search form (`role="search"`). Looked for inside `<main>` only, because the
 * header's no-script theme switch is a form too (two: the theme control and its copy in the phone menu).
 */
const PAGE_FORM = /<form(?![^>]*role="search")[\s>]/;

/**
 * The whole content of every hidden segment (`<div hidden id="S:n">...</div>`), up to the `</div>` that closes it (nested
 * `div`s counted), so a form deep inside a segment is found too.
 */
function hiddenSegments(html: string): string[] {
  const segments: string[] = [];
  const opening = '<div hidden id="S:';
  for (let start = html.indexOf(opening); start >= 0; start = html.indexOf(opening, start + 1)) {
    const tag = /<div[\s>]|<\/div>/g;
    tag.lastIndex = start + 1;
    let depth = 1;
    let end = html.length;
    for (let match = tag.exec(html); match !== null; match = tag.exec(html)) {
      depth += match[0] === "</div>" ? -1 : 1;
      if (depth === 0) {
        end = match.index;
        break;
      }
    }
    segments.push(html.slice(start, end));
  }
  return segments;
}

interface FirstHtml {
  route: string;
  status: number;
  total: number;
  head: number;
  header: number;
  footer: number;
  mainOffset: number;
  formOffset: number;
  footerEnd: number;
  outlinedSegments: number;
  /** The start of each hidden segment, to see what was outlined (for the ADR table; the assertions are below). */
  outlined: string[];
}

function measure(route: string, status: number, html: string): FirstHtml {
  const mainStart = html.indexOf("<main");
  const mainEnd = html.indexOf("</main>", mainStart);
  const formInMain = mainStart < 0 ? -1 : html.slice(mainStart, mainEnd).search(PAGE_FORM);
  return {
    route,
    status,
    total: bytes(html),
    head: bytes(between(html, "<head>", "</head>")),
    header: bytes(between(html, "<header", "</header>")),
    footer: bytes(between(html, "<footer", "</footer>")),
    mainOffset: byteOffset(html, "<main"),
    formOffset: formInMain < 0 ? -1 : bytes(html.slice(0, mainStart + formInMain)),
    footerEnd: byteOffset(html, "</footer>"),
    outlinedSegments: hiddenSegments(html).length,
    outlined: hiddenSegments(html).map((segment) => segment.slice('<div hidden id="'.length, 176)),
  };
}

for (const locale of ["uk", "en"] as const) {
  for (const path of [...FORM_ROUTES, ...SHELL_ROUTES]) {
    const route = `/${locale}${path}`;
    test(`${route}: the page is in the first HTML (no loading view, no hidden segment)`, async ({
      request,
    }) => {
      const response = await request.get(route);
      expect(response.status(), route).toBe(200);
      const html = await response.text();
      const facts = measure(route, response.status(), html);
      console.log(`FIRST-HTML ${JSON.stringify(facts)}`);

      const main = between(html, "<main", "</main>");
      expect(main, "the page has a <main> in the first HTML").not.toBe("");
      // A pending boundary in main means the page itself streams later. A route-level loading view can only appear as the
      // fallback of such a boundary, so this also proves no loading view stands in for the page (without depending on its
      // text); the form routes below also check that nothing `aria-busy` precedes the form.
      expect(main, "a pending Suspense boundary in <main>").not.toContain('<template id="B:');
      // No hidden segment may carry a page form.
      for (const segment of hiddenSegments(html)) {
        expect(segment, "a form inside a hidden segment").not.toMatch(PAGE_FORM);
      }
      if (FORM_ROUTES.includes(path)) {
        expect(facts.formOffset, "the page's form is inside <main>").toBeGreaterThan(
          facts.mainOffset,
        );
        const mainEnd = byteOffset(html, "</main>");
        expect(facts.formOffset).toBeLessThan(mainEnd);
        // Nothing busy precedes the form: no loading view, no skeleton of a pending page.
        const beforeForm = main.slice(0, main.search(PAGE_FORM));
        expect(beforeForm, 'aria-busy="true" before the form').not.toContain('aria-busy="true"');
      }
    });
  }
}

/** CLS (ADR 0048, plan section 7): under 0.05 cold (new context, empty browser cache) and warm (reload). */
const CLS_PAGES = [
  { path: "/uk", ready: "main [data-hero]" },
  { path: "/uk/catalog", ready: "main h1" },
  { path: "/uk/account/register", ready: 'main form:not([role="search"])' },
  { path: "/en/account/register", ready: 'main form:not([role="search"])' },
] as const;

for (const width of [390, 1280]) {
  for (const { path, ready } of CLS_PAGES) {
    test(`${path} at ${width} px: layout shift under 0.05, cold and warm`, async ({
      browser,
      extraHTTPHeaders,
    }) => {
      // A new context for an empty browser cache; it carries the test's client marker like the `page` fixture would.
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        ...(extraHTTPHeaders === undefined ? {} : { extraHTTPHeaders }),
      });
      const page = await context.newPage();
      await watchLayoutShifts(page, ready);
      for (const run of ["cold", "warm"] as const) {
        if (run === "cold") await page.goto(path);
        else await page.reload();
        await expect(page.locator(ready).first()).toBeVisible();
        await page.waitForLoadState("load");
        await page.mouse.wheel(0, 3000);
        await page.waitForTimeout(500);
        const shifts = await readLayoutShifts(page);
        const total = shifts.beforeReady + shifts.afterReady;
        console.log(
          `CLS ${JSON.stringify({ path, width, run, total: Number(total.toFixed(4)), beforeReady: Number(shifts.beforeReady.toFixed(4)), afterReady: Number(shifts.afterReady.toFixed(4)) })}`,
        );
        expect(total, `${run}: ${shifts.sources.join(" | ")}`).toBeLessThan(0.05);
      }
      await context.close();
    });
  }
}

for (const width of [390, 1280]) {
  test(`/uk/checkout at ${width} px: cold layout shift under 0.05 with a delayed cart`, async ({
    page,
    shopper,
  }) => {
    const path = "/uk/checkout";
    const ready = '#checkout-section-contact-header[aria-expanded="true"]';
    await page.setViewportSize({ width, height: 800 });
    const variant = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
    await shopper.addToCart(variant.id, 1);

    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = false;
    await page.route(
      (url) => url.pathname === "/store/cart",
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        intercepted = true;
        await held;
        await route.continue();
      },
    );

    await watchLayoutShifts(page, ready);
    const loading = page.getByRole("status").filter({ hasText: "Завантажуємо оформлення" });
    const loadingDelivery = page
      .locator('main [aria-busy="true"][aria-hidden="true"] section')
      .nth(1);
    let reservedDeliveryY: number;
    try {
      await page.goto(path);
      await expect.poll(() => intercepted).toBe(true);
      await expect(loading).toBeVisible();
      await expect(page.locator(ready)).toHaveCount(0);
      // Let the first layout paint before releasing the cart response.
      await page.waitForTimeout(500);
      reservedDeliveryY = await loadingDelivery.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
    } finally {
      release();
    }

    await expect(loading).toHaveCount(0);
    await expect(page.locator(ready)).toBeVisible();
    await expect(page.getByLabel("Електронна пошта", { exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    // CLS can miss replaced nodes and movement below the fold. Check the reserved accordion geometry too.
    const deliveryY = await page
      .locator("main section", { has: page.locator("#checkout-section-delivery-header") })
      .evaluate((node) => node.getBoundingClientRect().top);
    expect(Math.abs(deliveryY - reservedDeliveryY)).toBeLessThan(16);
    const shifts = await readLayoutShifts(page);
    expect(shifts.readyAt).not.toBeNull();
    const total = shifts.beforeReady + shifts.afterReady;
    console.log(
      `CLS ${JSON.stringify({ path, width, run: "cold", total: Number(total.toFixed(4)), beforeReady: Number(shifts.beforeReady.toFixed(4)), afterReady: Number(shifts.afterReady.toFixed(4)) })}`,
    );
    expect(total, shifts.sources.join(" | ")).toBeLessThan(0.05);
  });
}
