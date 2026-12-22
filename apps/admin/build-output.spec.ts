import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { adminBrand, FAVICON_FILES } from "./brand-html";
import { ADMIN_SECURITY_HEADERS } from "./security-headers";
import { LOCALE_STORAGE_KEY } from "./src/i18n/locale-preference";
import { LAZY_FILES, eagerMessages } from "./src/messages";
import { ADMIN_BASE_PATH } from "./src/router/base-path";

/**
 * Checks of the BUILT SPA (`vite build`, run by `pnpm build`; the root `pnpm test` builds first). Without `dist/` this
 * fails instead of skipping: an unchecked build must not pass. Plan step 4b: no inline script (the CSP has
 * `script-src 'self'`), no external URL, every asset under the base path, one chunk per area, an entry budget, no zod,
 * one shared browser preference/checklist storage accessor.
 */

const dist = join(import.meta.dirname, "dist");

/**
 * The JavaScript loaded before any area: the entry chunk and its static imports. Measured 2026-10-19 (step 4b): 392 050
 * bytes raw, 120 027 gzip (React and React DOM about 218 KB, react-router about 95 KB, the shell, the UI library, the admin
 * client and both message catalogues the rest). The budget leaves about 12 % headroom; raising it is a decision for the PR
 * that needs it, with the new measurement. Step 5 (catalog dictionaries): 439 481 bytes raw, 129 557 gzip, because its uk
 * and en messages (47 KB) were merged into the entry. Step 6a loads each area's messages with the area (one small chunk
 * per file and language): 398 093 bytes raw, 121 328 gzip with the same areas; the budget stays, about 10 % above that.
 * Shipping plan step 11 (the five Shipping routes and their titles; the area itself is a lazy chunk): 412 023 bytes raw, 123 506 gzip
 * before and 414 174 raw, 123 878 gzip after.
 * Email plan step 11 (the five Email routes, their titles and the email client methods; the area itself is a lazy chunk of
 * 31 404 bytes raw, 8 074 gzip): 415 472 raw, 123 830 gzip before and 417 312 raw, 124 169 gzip after.
 * Search plan step 10b (the two Search routes and their titles; the area is a lazy chunk of 27 817 bytes raw, 7 763 gzip):
 * 425 447 raw, 127 561 gzip before and 426 210 raw, 127 733 gzip after.
 * UX repairs batch 3B (the phone header behind the Menu button, the table scroll hint callout, the date format line in the
 * eager `common` messages): 439 651 raw, 131 228 gzip before (349 bytes of headroom left) and 440 412 raw, 131 421 gzip
 * after; the raw budget moves to 445 000 (the gzip budget, the one that reaches the browser, is unchanged).
 * Blog PR 5 (the admin feature registry E8: the registry, the enabled-features read and gate of the shell, feature routes and
 * navigation entries, plus the blog's manifest; the blog's screens and messages are lazy chunks): 441 990 raw, 131 840 gzip
 * before and 447 298 raw, 133 774 gzip after; the raw budget moves to 450 000 (the gzip budget is unchanged, about 1.2 KB
 * left: the next shell-level change will need a decision).
 * Admin shell redesign PR 1 (icons, collapsed sidebar, top-layer tooltips and account disclosure): 447 298 raw, 133 774
 * gzip before and 456 996 raw, 136 998 gzip after (Node 22, entry plus static imports, gzip level 9; 3 chunks); both caps
 * are exceeded, so raw moves to 461 600 and gzip to 138 400 (about measured size plus 1 %, orchestrator decision).
 * Admin sidebar overflow (PR 325: compact navigation, scroll hint and reveal; already trimmed to fit) plus the
 * payments-to-review counter (PR 314): 461 176 raw, 138 412 gzip (Node 22, gzip level 9; 3 chunks), 12 bytes over the
 * gzip cap; raw moves to 465 800 and gzip to 139 800 (again about measured size plus 1 %, owner's decision 2026-11-15).
 * WayForPay PR #385 (the refund-resolution operation and method of the admin api-client, which the entry imports: +218
 * bytes, 465 857 raw alone) and discounts PR 2 (the API's problem code `discount_unavailable` in the eager problem-code
 * list and its uk and en `errors` messages: +220 bytes, 465 859 raw alone), each raised from 465 639 raw; merged: 466 077
 * raw, 139 350 gzip (Node 22, gzip level 9; 3 chunks), 277 bytes over the raw cap; raw moves to 470 800 (about measured
 * size plus 1 %; ONE orchestrator decision of 2026-11-30 covering both increments), gzip is unchanged.
 * Cash on delivery step 3 (the admin client's COD routes plus eleven uk and en COD rule messages in the eager `errors`
 * file): 470 448 raw, 140 242 gzip, 442 bytes over the gzip cap. Orchestrator decision 2026-12-01: the caps stay; the COD
 * rule messages move to the lazy `orders` file (`ORDER_AREA_REASON_CODES` in `src/lib/problem-messages.ts`, only the
 * orders and payments areas meet them and both load `orders`): 467 249 raw, 139 578 gzip (Node 22, gzip level 9; 3 chunks).
 * Discounts PR 5: the growth is the coupons' manifest (in the entry, eager by ADR 0049 E8, like the blog's), the preload
 * list of its lazy chunks (the screens and the messages, whose hashed names the entry names) and the shell's
 * enabled-features context for the order detail's discount-source extension point. 466 077 raw, 139 357 gzip before and
 * 468 005 raw, 139 798 to 139 818 gzip after across builds of the same code (Node 22, gzip level 9; 3 chunks: the hashed
 * names change the entry's gzip size by a few bytes), at or above the cap, so gzip moves from 139 800 to 141 200 (about
 * measured size plus 1 %), APPROVED by the orchestrator on 2026-12-01 (plan section 16, "PR 5 decisions" (b)); raw stays
 * 470 800.
 * Security bump of react-router 8.4.0 to 8.5.1 (GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj; owner-approved 2026-12-01):
 * 468 005 raw, 139 566 gzip before and 471 264 raw, 140 493 gzip after (gzip level 9; 3 chunks), 464 bytes over the raw
 * cap; raw moves to 476 000 (about measured size plus 1 %, orchestrator decision 2026-12-01), gzip is unchanged.
 * Manual cash on delivery (ADR 0066: the admin client's manual waybill route and two orders-area reasons) went 26 bytes
 * over the gzip cap in the client build (CI, heisenberg-ice: 141 226). The caps stay: the orders-area reason list leaves
 * the shell's `KNOWN_REASON_CODES` for `areas/orders/order-reasons.ts` (lazy; the orders and payments areas describe their
 * refusals with it). Client build, gzip level 9, 3 chunks, measured locally: 473 466 raw, 140 992 gzip on main, 473 697 raw,
 * 141 045 gzip with the manual COD change and 473 303 raw, 140 894 gzip after the move.
 * Password show/hide toggle (the shared `PasswordInput` and its eye icons on the eager sign-in form, plus its two uk and en
 * `common` labels), gzip level 9, 3 chunks, Node 22: template 473 109 raw, 140 871 gzip on main and 474 592 raw, 141 368 gzip
 * after; client build (heisenberg-ice, the larger) 473 303 raw, 140 894 gzip on main and 474 786 raw, 141 410 gzip after,
 * 210 bytes over the gzip cap. Gzip moves to 142 800 (about the larger measured size plus 1 %, orchestrator decision
 * 2026-12-02), raw is unchanged.
 */
const INITIAL_JS_BUDGET = { raw: 476_000, gzip: 142_800 };

/** Every lazily loaded area module of the route table. */
const AREA_MODULES = [
  "src/areas/account/account-page.tsx",
  "src/areas/products/index.tsx",
  "src/areas/catalog-dictionaries/index.tsx",
  "src/areas/orders/index.tsx",
  "src/areas/customers/index.tsx",
  "src/areas/users/index.tsx",
  "src/areas/shipping/index.tsx",
  "src/areas/email/index.tsx",
  "src/areas/integrations/index.tsx",
  "src/areas/reports/index.tsx",
  "src/areas/payments/index.tsx",
  "src/areas/privacy/index.tsx",
  "src/areas/audit/index.tsx",
  "src/areas/search/index.tsx",
  "src/areas/help/index.tsx",
  "src/areas/home/home-workspace.tsx",
];

interface ManifestChunk {
  file: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
}

function read(path: string): string {
  if (!existsSync(path)) {
    throw new Error(
      `${path} is missing: run \`pnpm build\` (or \`pnpm --filter @fluxkit/admin build\`) first.`,
    );
  }
  return readFileSync(path, "utf8");
}

const html = read(join(dist, "index.html"));
const manifest = JSON.parse(read(join(dist, ".vite", "manifest.json"))) as Record<
  string,
  ManifestChunk
>;
const assets = readdirSync(join(dist, "assets"));
const scripts = assets.filter((name) => name.endsWith(".js"));
const styles = assets.filter((name) => name.endsWith(".css"));
const asset = (name: string) => readFileSync(join(dist, "assets", name), "utf8");

function entry(): [string, ManifestChunk] {
  const found = Object.entries(manifest).filter(([, chunk]) => chunk.isEntry === true);
  expect(found).toHaveLength(1);
  return found[0] as [string, ManifestChunk];
}

/** The entry chunk and everything it imports statically, as manifest keys. */
function initialChunks(): Set<string> {
  const [key] = entry();
  const seen = new Set<string>();
  const visit = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const child of manifest[name]?.imports ?? []) visit(child);
  };
  visit(key);
  return seen;
}

describe("built index.html (strict CSP: script-src 'self', no external resources)", () => {
  it("has no inline script, no inline style, no event handler attribute and no base element", () => {
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scriptTags.length).toBeGreaterThan(0);
    for (const [, attributes, body] of scriptTags) {
      expect(attributes, "every script has a src").toMatch(/\ssrc="/);
      expect((body as string).trim(), "no inline script body").toBe("");
    }
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/<base\b/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it("loads every file from the SPA's own assets under the base path, nothing external", () => {
    const urls = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((match) => match[1] as string);
    expect(urls.length).toBeGreaterThanOrEqual(2);
    // A fork's favicon (`apps/admin/public/favicon.*`, ADR 0047) is the one file outside `assets/`.
    const favicon = `${ADMIN_BASE_PATH}/(?:${FAVICON_FILES.join("|").replace(/\./g, "\\.")})`;
    for (const url of urls)
      expect(url, url).toMatch(new RegExp(`^(?:${ADMIN_BASE_PATH}/assets/[\\w.-]+|${favicon})$`));
    expect(html).not.toMatch(/https?:|\/\/[a-z]/i);
  });

  it("keeps the CSS free of external imports and URLs", () => {
    expect(styles.length).toBeGreaterThan(0);
    for (const name of styles) {
      const css = asset(name);
      expect(css, name).not.toMatch(/@import/);
      for (const match of css.matchAll(/url\(([^)]*)\)/g)) {
        expect(match[1], name).not.toMatch(/https?:|^["']?\/\//);
      }
    }
  });

  it("has the admin's name as its one document title, from the messages (ADR 0047), and a favicon only from public/", () => {
    expect([...html.matchAll(/<title>([^<]*)<\/title>/g)].map((match) => match[1])).toEqual([
      eagerMessages.en["app.name"],
    ]);
    const brand = adminBrand(join(import.meta.dirname, "public"));
    const icons = [...html.matchAll(/<link rel="icon" href="([^"]*)"/g)].map((match) => match[1]);
    expect(icons).toEqual(brand.favicon === null ? [] : [`${ADMIN_BASE_PATH}/${brand.favicon}`]);
    if (brand.favicon !== null) expect(existsSync(join(dist, brand.favicon))).toBe(true);
  });

  it("is meant to be served with the policy of security-headers.ts", () => {
    expect(ADMIN_SECURITY_HEADERS["Content-Security-Policy"]).toContain("script-src 'self';");
  });
});

describe("route chunks and the entry budget", () => {
  it("builds every area as its own lazy chunk, outside the initial load", () => {
    const initial = initialChunks();
    const initialFiles = new Set([...initial].map((key) => manifest[key]?.file));
    const [, entryChunk] = entry();
    for (const module of AREA_MODULES) {
      const chunk = manifest[module];
      expect(chunk, module).toBeDefined();
      expect(chunk?.isDynamicEntry, module).toBe(true);
      expect(initialFiles.has(chunk?.file), `${module} is loaded on start`).toBe(false);
      expect(entryChunk.dynamicImports ?? [], module).toContain(module);
    }
  });

  it(`keeps the initial JavaScript under ${INITIAL_JS_BUDGET.raw} bytes raw and ${INITIAL_JS_BUDGET.gzip} gzip`, () => {
    let raw = 0;
    let gzip = 0;
    for (const key of initialChunks()) {
      const file = manifest[key]?.file as string;
      const content = readFileSync(join(dist, file));
      raw += content.length;
      gzip += gzipSync(content, { level: 9 }).length;
    }
    expect(raw).toBeGreaterThan(100_000);
    expect(raw).toBeLessThanOrEqual(INITIAL_JS_BUDGET.raw);
    expect(gzip).toBeLessThanOrEqual(INITIAL_JS_BUDGET.gzip);
  });
});

describe("message chunks", () => {
  it("keeps the lazy message files out of the initial JavaScript, each in its own chunk per language", () => {
    const initialCode = [...initialChunks()]
      .map((key) => manifest[key]?.file as string)
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(join(dist, file), "utf8"))
      .join("\n");
    for (const file of LAZY_FILES) {
      for (const locale of ["uk", "en"] as const) {
        const source = `src/messages/${locale}/${file}.json`;
        const chunk = manifest[source];
        expect(chunk?.isDynamicEntry, source).toBe(true);
        const messages = JSON.parse(
          readFileSync(join(import.meta.dirname, source), "utf8"),
        ) as Record<string, string>;
        // A text that an eager file also has (the same sentence in two places) is in the entry legitimately.
        const eagerValues = new Set(Object.values(eagerMessages[locale]));
        const values = Object.values(messages).filter(
          (value) => value.length > 20 && !eagerValues.has(value),
        );
        expect(values.length, source).toBeGreaterThan(5);
        for (const value of values) {
          expect(
            initialCode.includes(JSON.stringify(value).slice(1, -1)),
            `${source}: ${value}`,
          ).toBe(false);
        }
      }
    }
  });
});

describe("feature slices (ADR 0049, E8)", () => {
  const slices = readdirSync(join(import.meta.dirname, "src", "features"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  it("puts only each slice's manifest into the initial JavaScript: its screens and messages are lazy chunks", () => {
    const initial = initialChunks();
    const initialFiles = new Set([...initial].map((key) => manifest[key]?.file));
    const initialCode = [...initialFiles]
      .filter((file): file is string => file !== undefined && file.endsWith(".js"))
      .map((file) => readFileSync(join(dist, file), "utf8"))
      .join("\n");
    for (const slice of slices) {
      const keys = Object.keys(manifest).filter((key) => key.startsWith(`src/features/${slice}/`));
      const lazy = keys.filter((key) => manifest[key]?.isDynamicEntry === true);
      expect(lazy.length, `${slice}: lazy chunks`).toBeGreaterThanOrEqual(3);
      for (const key of lazy) {
        expect(initialFiles.has(manifest[key]?.file), `${key} is loaded on start`).toBe(false);
      }
      for (const locale of ["uk", "en"] as const) {
        const source = `src/features/${slice}/messages/${locale}.json`;
        expect(manifest[source]?.isDynamicEntry, source).toBe(true);
        const messages = JSON.parse(
          readFileSync(join(import.meta.dirname, source), "utf8"),
        ) as Record<string, string>;
        const values = Object.values(messages).filter((value) => value.length > 20);
        expect(values.length, source).toBeGreaterThan(5);
        for (const value of values) {
          expect(
            initialCode.includes(JSON.stringify(value).slice(1, -1)),
            `${source}: ${value}`,
          ).toBe(false);
        }
      }
    }
  });
});

describe("bundle content", () => {
  it("contains no zod (the admin does not import @fluxkit/core)", () => {
    for (const name of scripts) expect(asset(name), name).not.toMatch(/\$ZodType|ZodError|\bzod\b/);
  });

  // One accessor (`browserStorage` in `i18n-context.tsx`); the help checklist reaches storage through it, so the word
  // appears once, in the chunk that holds both preference keys.
  it("uses localStorage once, through the shared preference/checklist storage accessor", () => {
    const uses = scripts.flatMap((name) =>
      [...asset(name).matchAll(/localStorage/g)].map(() => name),
    );
    expect(uses).toHaveLength(1);
    expect(asset(uses[0] as string)).toContain(LOCALE_STORAGE_KEY);
    expect(asset(uses[0] as string)).toContain("fluxkit.admin.sidebarCollapsed");
  });

  it("touches sessionStorage only inside react-router (its view-transition read; the SPA writes nothing there)", () => {
    for (const name of scripts) {
      const text = asset(name);
      if (text.includes("sessionStorage")) expect(text, name).toContain("remix-router-transitions");
    }
    for (const name of scripts) expect(asset(name), name).not.toMatch(/document\.cookie/);
  });
});
