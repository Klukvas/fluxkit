import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { Page, Request, Response } from "@playwright/test";
import {
  assertFeatureOffScripts,
  collectHydrationWarnings,
  captureScriptBodies,
  captureHydrationPages,
} from "./support/public-html.ts";

function scriptRequest(): Request {
  return { resourceType: () => "script" } as unknown as Request;
}

function capture(excluded: ReadonlySet<Request>) {
  let listener: ((response: Response) => void) | undefined;
  const scripts = captureScriptBodies(
    {
      on: (_event: string, callback: (response: Response) => void) => {
        listener = callback;
      },
    } as unknown as Page,
    { excludedRequests: excluded, successfulOnly: true },
  );
  return {
    scripts,
    respond(request: Request, text: () => Promise<string>) {
      if (listener === undefined) throw new Error("Missing response listener");
      listener({
        request: () => request,
        ok: () => true,
        url: () => "https://smoke.invalid/_next/static/chunks/cart.js",
        text,
      } as unknown as Response);
    },
  };
}

describe("document-scoped script capture", () => {
  it("excludes a proven previous-document response arriving after navigation starts", async () => {
    const previous = scriptRequest();
    const current = scriptRequest();
    const excluded = new Set<Request>();
    const observation = capture(excluded);
    // The checkpoint records request identities, not URLs: the new document loads the same bundle.
    excluded.add(previous);
    const oldText = vi.fn(() =>
      Promise.reject(new Error("No resource with given identifier found")),
    );
    observation.respond(previous, oldText);
    observation.respond(current, () => Promise.resolve("real current bundle"));
    expect(oldText).not.toHaveBeenCalled();
    expect(observation.scripts).toHaveLength(1);
    await expect(observation.scripts[0]?.body).resolves.toEqual({
      ok: true,
      text: "real current bundle",
    });
  });

  it("records unavailable current-document bodies explicitly", async () => {
    const observation = capture(new Set());
    observation.respond(scriptRequest(), () => Promise.reject(new Error("Body unavailable")));
    await expect(observation.scripts[0]?.body).resolves.toEqual({ ok: false });
  });

  it("retains coupon code in a readable real current bundle for the negative assertion", async () => {
    const observation = capture(new Set());
    observation.respond(scriptRequest(), () => Promise.resolve('fetch("/store/cart/coupon")'));
    const body = await observation.scripts[0]?.body;
    expect(body?.ok && body.text.includes("/store/cart/coupon")).toBe(true);
  });
});

describe("successful script responses", () => {
  it.each([302, 304, 404])(
    "does not count HTTP %s as successful real bundle coverage",
    async (status) => {
      let listener: ((response: Response) => void) | undefined;
      const scripts = captureScriptBodies(
        {
          on: (_event: string, callback: (response: Response) => void) => {
            listener = callback;
          },
        } as unknown as Page,
        { successfulOnly: true },
      );
      const text = vi.fn(() => Promise.resolve("response text"));
      if (listener === undefined) throw new Error("Missing response listener");
      listener({
        request: () => scriptRequest(),
        ok: () => status >= 200 && status < 300,
        text,
      } as unknown as Response);
      expect(text).not.toHaveBeenCalled();
      expect(scripts).toEqual([]);
      await expect(assertFeatureOffScripts(scripts, "https://smoke.invalid")).rejects.toThrow(
        "requires readable real loaded bundles",
      );
    },
  );
});

describe("scoped feature-off bundle scan", () => {
  const entry = (body: Promise<import("./support/public-html.ts").ScriptBody>) => ({
    url: "https://smoke.invalid/_next/static/chunks/cart.js",
    body,
  });
  it("checks readable real bundles when another current body is unavailable", async () => {
    await expect(
      assertFeatureOffScripts(
        [
          entry(Promise.resolve({ ok: false })),
          entry(Promise.resolve({ ok: true, text: "real bundle" })),
        ],
        "https://smoke.invalid",
      ),
    ).resolves.toBeUndefined();
  });
  it("fails without nonempty readable real bundles", async () => {
    await expect(
      assertFeatureOffScripts(
        [entry(Promise.resolve({ ok: false })), entry(Promise.resolve({ ok: true, text: "  " }))],
        "https://smoke.invalid",
      ),
    ).rejects.toThrow("requires readable real loaded bundles");
  });
  it("fails when any readable bundle contains the disabled coupon endpoint", async () => {
    await expect(
      assertFeatureOffScripts(
        [
          entry(Promise.resolve({ ok: true, text: "real bundle" })),
          entry(Promise.resolve({ ok: true, text: 'fetch("/store/cart/coupon")' })),
        ],
        "https://smoke.invalid",
      ),
    ).rejects.toThrow("Disabled coupon endpoint");
  });
  it("rejects a foreign bundle even if its body is unavailable", async () => {
    await expect(
      assertFeatureOffScripts(
        [{ url: "https://foreign.invalid/bundle.js", body: Promise.resolve({ ok: false }) }],
        "https://smoke.invalid",
      ),
    ).rejects.toThrow("Foreign script");
  });
});

describe("hydration warnings", () => {
  it("retains React mismatch and minified warning messages across routes", () => {
    const page = new EventEmitter();
    const warnings = collectHydrationWarnings(page as unknown as Page);
    for (const text of [
      "A tree hydrated but some attributes of the server rendered HTML did not match",
      "Minified React error #418",
      "Hydration failed because the server rendered HTML did not match",
    ])
      page.emit("console", { type: () => "warning", text: () => text });
    page.emit("console", { type: () => "warning", text: () => "Unrelated warning" });
    expect(warnings()).toHaveLength(3);
    // A later document warning must not reset the earlier mismatch evidence.
    page.emit("console", { type: () => "warning", text: () => "Minified React error #425" });
    expect(warnings()).toHaveLength(4);
  });
});

describe("independent hydration pages", () => {
  it("retains setup and late earlier-page errors without filtering genuine fetch failures", () => {
    const hydration = captureHydrationPages("https://smoke.invalid");
    const setup = new EventEmitter();
    const catalog = new EventEmitter();
    const checkout = new EventEmitter();
    for (const page of [setup, catalog, checkout]) hydration.observe(page as unknown as Page);
    const consoleError = (text: string) => ({
      type: () => "error",
      text: () => text,
      location: () => ({ url: "https://smoke.invalid/_next/static/app.js" }),
      args: () => [],
    });
    setup.emit("pageerror", new Error("Setup hydration failed"));
    checkout.emit("console", consoleError("Failed to fetch RSC payload"));
    catalog.emit("pageerror", new Error("Fetch API cannot load due to access control checks"));
    expect(hydration.errors()).toEqual([
      "Setup hydration failed",
      "Fetch API cannot load due to access control checks",
      "Failed to fetch RSC payload",
    ]);
    // Reading the aggregate never resets earlier-page evidence.
    setup.emit("pageerror", new Error("Late setup exception"));
    expect(hydration.errors()).toContain("Late setup exception");
    expect(hydration.errors()).toHaveLength(4);
    catalog.emit("console", { type: () => "warning", text: () => "Minified React error #418" });
    checkout.emit("console", { type: () => "warning", text: () => "Hydration mismatch" });
    expect(hydration.warnings()).toEqual(["Minified React error #418", "Hydration mismatch"]);
  });

  it("keeps successful real bundle bodies local to their original page", async () => {
    const hydration = captureHydrationPages("https://smoke.invalid");
    const catalog = new EventEmitter();
    const checkout = new EventEmitter();
    const catalogScripts = hydration.observe(catalog as unknown as Page);
    const checkoutScripts = hydration.observe(checkout as unknown as Page);
    const response = (text: string) => ({
      request: scriptRequest,
      ok: () => true,
      url: () => "https://smoke.invalid/_next/static/app.js",
      text: () => Promise.resolve(text),
    });
    catalog.emit("response", response('fetch("/store/cart/coupon")'));
    checkout.emit("response", response("checkout bundle"));
    await expect(
      assertFeatureOffScripts(checkoutScripts, "https://smoke.invalid"),
    ).resolves.toBeUndefined();
    await expect(assertFeatureOffScripts(catalogScripts, "https://smoke.invalid")).rejects.toThrow(
      "Disabled coupon endpoint",
    );
  });
});
