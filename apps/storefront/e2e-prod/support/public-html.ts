import type { Page, Request } from "@playwright/test";
import { collectBrowserErrors } from "./console.ts";

export const clsUnavailableReason =
  "This engine does not expose layout-shift PerformanceObserver entries. CLS is not measured; cold and warm viewport/overflow checks still run.";

/** Chromium must retain measured CLS coverage; unavailable WebKit telemetry is explicitly skipped. */
export async function supportsLayoutShift(page: Page): Promise<boolean> {
  const supported = await page.evaluate(() =>
    PerformanceObserver.supportedEntryTypes.includes("layout-shift"),
  );
  if (!supported && page.context().browser()?.browserType().name() === "chromium")
    throw new Error(
      "Chromium must expose layout-shift telemetry; refusing unmeasured CLS coverage.",
    );
  return supported;
}

/** Keep every page alive and observed: replacing a document can cancel its pending RSC prefetch work. */
export function captureHydrationPages(baseURL: string): {
  observe: (page: Page) => ReturnType<typeof captureScriptBodies>;
  errors: () => string[];
  warnings: () => string[];
} {
  const errors: (() => string[])[] = [];
  const warnings: (() => string[])[] = [];
  return {
    observe(page) {
      errors.push(collectBrowserErrors(page, baseURL));
      warnings.push(collectHydrationWarnings(page));
      return captureScriptBodies(page, { successfulOnly: true });
    },
    errors: () => errors.flatMap((read) => read()),
    warnings: () => warnings.flatMap((read) => read()),
  };
}

/** Read complete streamed div segments, including nested divs, without mistaking later inline forms for segment content. */
export function hiddenSegments(html: string): string[] {
  const segments: string[] = [];
  const opening = '<div hidden id="S:';
  for (let start = html.indexOf(opening); start >= 0; start = html.indexOf(opening, start + 1)) {
    const tags = /<div[\s>]|<\/div>/g;
    tags.lastIndex = start + 1;
    let depth = 1;
    let end = html.length;
    for (let match = tags.exec(html); match !== null; match = tags.exec(html)) {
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

export type ScriptBody = { ok: true; text: string } | { ok: false };

/** Cache bodies while their document is alive; navigation invalidates Chromium response handles. */
export function captureScriptBodies(
  page: Page,
  {
    excludedRequests = new Set<Request>(),
    successfulOnly = false,
  }: {
    excludedRequests?: ReadonlySet<Request>;
    successfulOnly?: boolean;
  } = {},
): { url: string; body: Promise<ScriptBody> }[] {
  const scripts: { url: string; body: Promise<ScriptBody> }[] = [];
  page.on("response", (response) => {
    if (
      response.request().resourceType() !== "script" ||
      excludedRequests.has(response.request()) ||
      (successfulOnly && !response.ok())
    )
      return;
    scripts.push({
      url: response.url(),
      // Attach both handlers immediately so a failed read never becomes an unhandled rejection.
      body: response.text().then(
        (text): ScriptBody => ({ ok: true, text }),
        (): ScriptBody => ({ ok: false }),
      ),
    });
  });
  return scripts;
}

/** Include script responses that arrive while earlier bodies are being consumed. */
export async function settleScriptBodies(
  scripts: readonly { url: string; body: Promise<ScriptBody> }[],
): Promise<void> {
  for (let count = -1; count !== scripts.length;) {
    count = scripts.length;
    await Promise.all(scripts.map((script) => script.body));
  }
}

/** Inspect readable successful bundles only; Chromium can discard cached/obsolete response bodies. */
export async function assertFeatureOffScripts(
  scripts: readonly { url: string; body: Promise<ScriptBody> }[],
  baseURL: string,
): Promise<void> {
  for (const script of scripts) {
    if (new URL(script.url).origin !== baseURL)
      throw new Error("Foreign script in feature-off scan");
  }
  const bodies = await Promise.all(scripts.map((script) => script.body));
  const readable = bodies.flatMap((body) => (body.ok && body.text.trim() ? [body.text] : []));
  if (readable.length === 0)
    throw new Error("Feature-off check requires readable real loaded bundles");
  if (readable.some((body) => body.includes("/store/cart/coupon")))
    throw new Error("Disabled coupon endpoint found in a loaded bundle");
}

/** Browser errors are collected separately; retain every hydration warning across document changes. */
export function collectHydrationWarnings(page: Page): () => string[] {
  const warnings: string[] = [];
  page.on("console", (entry) => {
    if (entry.type() === "warning" && /hydrat|#418|#423|#425/i.test(entry.text()))
      warnings.push(entry.text());
  });
  return () => [...warnings];
}
