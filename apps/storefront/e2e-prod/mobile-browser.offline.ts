import { chromium, webkit, expect } from "@playwright/test";
import { mobileDevices } from "./support/mobile-projects.ts";
import {
  activate,
  choose,
  configureTouch,
  desktopViewport,
  hasTouch,
  mobileField,
  reachable,
  repeatSubmit,
  target44,
} from "./support/mobile.ts";

const selection = process.argv.slice(2);
if (
  selection.length > 1 ||
  (selection[0] !== undefined && !["--device=ios", "--device=android"].includes(selection[0]))
)
  throw new Error("Use no option, --device=ios, or --device=android.");

// These contexts render only a synthetic document. Every URL is aborted before transport.
// No deployment, services, runtime() or production ledger is opened.
for (const [name, engine, descriptor] of [
  ["ios", webkit, mobileDevices.ios],
  ["android", chromium, mobileDevices.android],
] as const) {
  if (selection[0] && selection[0] !== `--device=${name}`) continue;
  if (!descriptor) throw new Error("Missing pinned descriptor");
  const browser = await engine.launch({ headless: true });
  try {
    expect(browser.browserType().name()).toBe(name === "ios" ? "webkit" : "chromium");
    const context = await browser.newContext({ ...descriptor, serviceWorkers: "block" });
    configureTouch(context, descriptor.hasTouch);
    let requests = 0;
    await context.route("**/*", async (route) => {
      requests += 1;
      await route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>input{font-size:16px}button,label{display:block;width:160px;height:48px}#cover{display:none;position:fixed;inset:0;z-index:99}</style><button id="cta">Continue</button><label><input type="checkbox">Save</label><input id="email" type="email" inputmode="email" autocomplete="email"><input id="phone" type="tel" inputmode="tel" autocomplete="tel"><div id="cover"></div>`,
    );
    await page.evaluate(() => {
      const button = document.querySelector("button");
      button?.addEventListener("touchstart", () => button.setAttribute("data-touch", "yes"));
    });
    const geometry = await page.evaluate(() => ({
      width: innerWidth,
      dpr: devicePixelRatio,
      touch: navigator.maxTouchPoints,
      coarse: matchMedia("(pointer: coarse)").matches,
      ua: navigator.userAgent,
    }));
    expect(geometry).toMatchObject({
      width: descriptor.viewport.width,
      dpr: descriptor.deviceScaleFactor,
      coarse: true,
      ua: descriptor.userAgent,
    });
    // Mobile WebKit can report maxTouchPoints=0; actual touch delivery below is authoritative.
    expect(await hasTouch(page)).toBe(true);
    expect(descriptor.defaultBrowserType).toBe(name === "ios" ? "webkit" : "chromium");
    await desktopViewport(page, { width: 320, height: 480 });
    expect(page.viewportSize()).toEqual(descriptor.viewport);
    const cta = page.locator("#cta");
    await activate(cta);
    expect(await cta.getAttribute("data-touch")).toBe("yes");
    await target44(cta);
    await reachable(cta);
    await repeatSubmit(cta);
    await choose(page.getByRole("checkbox"));
    await choose(page.getByRole("checkbox"), false);
    await mobileField(page.locator("#email"), "email");
    await mobileField(page.locator("#phone"), "tel");
    await page.locator("#cover").evaluate((node) => {
      (node as HTMLElement).style.display = "block";
    });
    await expect(reachable(cta)).rejects.toThrow("Primary CTA");
    expect(requests).toBe(0);
    await context.close();
    const native = await browser.newContext({
      ...descriptor,
      javaScriptEnabled: false,
      serviceWorkers: "block",
    });
    configureTouch(native, descriptor.hasTouch);
    await native.route("**/*", (route) => route.abort("blockedbyclient"));
    const nativePage = await native.newPage();
    await nativePage.setContent(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><details><summary>Native menu</summary><p>Native content</p></details>',
    );
    await activate(nativePage.locator("summary"));
    await expect(nativePage.locator("details")).toHaveAttribute("open", "");
    expect(await hasTouch(nativePage)).toBe(true);
    await native.close();
  } finally {
    await browser.close();
  }
  process.stdout.write(`${name}: offline UA/DPR/touch/CTA/form checks passed\n`);
}
