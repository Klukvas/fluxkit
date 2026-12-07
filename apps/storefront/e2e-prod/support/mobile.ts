import type { BrowserContext, Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

const touchContexts = new WeakMap<BrowserContext, boolean>();

/** The resolved Playwright option remains reliable with no JS and mobile WebKit. */
export function configureTouch(context: BrowserContext, touch: boolean): void {
  touchContexts.set(context, touch);
}

export async function hasTouch(page: Page): Promise<boolean> {
  const touch = touchContexts.get(page.context());
  if (touch === undefined) throw new Error("Touch input was not configured for this context.");
  return touch;
}

/** Device descriptors own mobile geometry; only legacy desktop coverage resizes. */
export async function desktopViewport(
  page: Page,
  size: { width: number; height: number },
): Promise<void> {
  if (!(await hasTouch(page))) await page.setViewportSize(size);
}

/** Ordinary shopper activation, with real touch events on touch contexts. */
export async function activate(
  control: Locator,
  options?: Parameters<Locator["click"]>[0],
): Promise<void> {
  if (!(await hasTouch(control.page()))) return control.click(options);
  const { position, timeout, force } = options ?? {};
  for (let index = 0; index < (options?.clickCount ?? 1); index += 1)
    await control.tap({ position, timeout, force });
}

export async function choose(control: Locator, checked = true): Promise<void> {
  if (await hasTouch(control.page())) {
    if ((await control.isChecked()) !== checked) {
      // Radio inputs may be visually hidden inside their actual touch-sized label.
      const label = control.locator("xpath=ancestor::label[1]");
      await activate((await label.count()) ? label : control);
    }
  } else await control.setChecked(checked);
  if (checked) await expect(control).toBeChecked();
  else await expect(control).not.toBeChecked();
}

/** Preserve the immediate repeat while the fixture holds the first placement response. */
export async function repeatSubmit(control: Locator): Promise<void> {
  if (!(await hasTouch(control.page()))) return control.dblclick();
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  if (!box) throw new Error("Submit control has no touch bounds.");
  const { touchscreen } = control.page();
  await touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

export async function target44(control: Locator): Promise<void> {
  const box = await control.boundingBox();
  if (!box) throw new Error("Primary touch control has no bounds.");
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
}

/** Hit-testing also detects fixed/sticky overlays covering the CTA after scrolling. */
export async function reachable(control: Locator): Promise<void> {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport();
  expect(
    await control.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit !== null && (hit === node || node.contains(hit));
    }),
    "Primary CTA is not covered by a fixed or sticky element",
  ).toBe(true);
}

/** Source contracts: login/register/checkout email and PhoneField; see README Mobile. */
export async function mobileField(control: Locator, kind: "email" | "tel"): Promise<void> {
  await expect(control).toHaveAttribute("type", kind);
  await expect(control).toHaveAttribute("inputmode", kind);
  await expect(control).toHaveAttribute("autocomplete", kind);
  if (!(await hasTouch(control.page()))) return;
  await activate(control);
  await expect(control).toBeFocused();
  if (control.page().context().browser()?.browserType().name() === "webkit")
    expect(
      await control.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
      "Focused iOS form input avoids Safari auto-zoom",
    ).toBeGreaterThanOrEqual(16);
}

/** Use a physical touch activation instead of assuming external-keyboard focus order. */
export async function pressOrTap(control: Locator, key = "Enter"): Promise<void> {
  if (await hasTouch(control.page())) await activate(control);
  else await control.press(key);
}

export function assertViewportGeometry(
  geometry: { clientWidth: number; scrollWidth: number; touch: boolean },
  viewportWidth: number | undefined,
): void {
  if (geometry.touch) {
    if (viewportWidth === undefined) throw new Error("Mobile context has no configured viewport.");
    expect(
      Math.abs(geometry.clientWidth - viewportWidth),
      "Mobile layout viewport matches the device width",
    ).toBeLessThanOrEqual(1);
  }
  expect(
    geometry.scrollWidth - geometry.clientWidth,
    "Document has no horizontal overflow",
  ).toBeLessThanOrEqual(0);
}
