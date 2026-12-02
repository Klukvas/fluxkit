import { expect, type Locator, type Page } from "@playwright/test";

/** The checkout form's contact fields and, for a cart that ships, the address (labels of `src/messages/en/checkout.json`). */
export interface CheckoutDetails {
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  city?: string;
  line1?: string;
}

export const DEFAULT_DETAILS = {
  phone: "+380501234567",
  firstName: "Olena",
  lastName: "Shevchenko",
  city: "Kyiv",
  line1: "1 Example Street",
} as const;

/** Waits for the initial automatic section choice, or its cancellation by shopper interaction. */
export async function waitForCheckoutSections(page: Page): Promise<void> {
  await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
}

/** Opens a checkout header by its title, preserving the fields of the section being closed. */
export async function openCheckoutSection(page: Page, name: string): Promise<void> {
  await waitForCheckoutSections(page);
  await waitForHydration(page);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = page.getByRole("button", {
    name: new RegExp(`^(?:\\d+\\. )?${escaped}(?: Edit| Змінити)?$`),
  });
  await expect(async () => {
    if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
    await expect(header).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** Fills Contact (keeping prefilled values) and presses Continue; the next incomplete section is open. */
export async function fillContactDetails(page: Page, details: CheckoutDetails): Promise<void> {
  await openCheckoutSection(page, "Contact details");
  const merged = { ...DEFAULT_DETAILS, ...details };
  if (details.email !== undefined)
    await page.getByLabel("Email", { exact: true }).fill(details.email);
  const phone = page.getByLabel("Phone", { exact: true });
  if ((await phone.inputValue()) === "") await phone.fill(merged.phone);
  const first = page.getByLabel("First name", { exact: true });
  if ((await first.inputValue()) === "") await first.fill(merged.firstName);
  const last = page.getByLabel("Last name", { exact: true });
  if ((await last.inputValue()) === "") await last.fill(merged.lastName);
  await page
    .getByRole("region", { name: /^(?:\d+\. )?Contact details$/ })
    .getByRole("button", { name: /^Continue to / })
    .click();
}

/** Fills Contact and Delivery with Continue after each; finishes with Payment open, also for digital carts. */
export async function fillCheckoutForm(page: Page, details: CheckoutDetails): Promise<void> {
  const merged = { ...DEFAULT_DETAILS, ...details };
  await fillContactDetails(page, details);
  const delivery = page.locator("#checkout-section-delivery-header");
  if ((await delivery.count()) > 0) {
    await openCheckoutSection(page, "Delivery");
    const next = page
      .getByRole("region", { name: /^(?:\d+\. )?Delivery$/ })
      .getByRole("button", { name: /^Continue to / });
    await expect(next).toBeEnabled();
    const line1 = page.getByLabel("Street and house number", { exact: true });
    if (await line1.isVisible()) {
      await page.getByLabel("City", { exact: true }).fill(merged.city);
      await line1.fill(merged.line1);
    }
    await next.click();
  }
  await expect(page.locator("#checkout-section-payment-header")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
}

/** Chooses one value of each named option on a product page (the radios are visually hidden: click the visible label). */
export async function chooseOptions(page: Page, choices: Record<string, string>): Promise<void> {
  for (const [option, value] of Object.entries(choices)) {
    await page
      .getByRole("group", { name: option, exact: true })
      .getByText(value, { exact: true })
      .click();
  }
}

/** The fragment after `#t=` of the current address: the guest order's access token. */
export function tokenOf(url: string): string {
  const match = /#t=([A-Za-z0-9_-]+)$/.exec(url);
  if (match === null) throw new Error(`No order token in the fragment of ${url}`);
  return match[1] as string;
}

/** The order number the order page shows in its heading. */
export async function orderNumberOnPage(page: Page): Promise<string> {
  const heading = page.getByRole("heading", { level: 1, name: /^Order / });
  await expect(heading).toBeVisible();
  return ((await heading.textContent()) ?? "").replace(/^Order\s+/, "").trim();
}

/** Presses Tab until `target` has the focus, and returns the ids of what was focused on the way (never uses the mouse). */
export async function tabTo(page: Page, target: Locator, limit = 80): Promise<string[]> {
  const path: string[] = [];
  for (let step = 0; step < limit; step += 1) {
    const focused = await target.evaluate((element) => element === document.activeElement);
    if (focused) return path;
    await page.keyboard.press("Tab");
    path.push(
      await page.evaluate(() => {
        const element = document.activeElement;
        return element === null
          ? "(none)"
          : element.id ||
              element.getAttribute("aria-label") ||
              element.textContent?.trim().slice(0, 30) ||
              element.tagName;
      }),
    );
  }
  throw new Error(
    `Tab never reached the target within ${String(limit)} presses; passed: ${path.join(" > ")}`,
  );
}

/** The text the storefront shows for an amount of UAH minor units in the `en` locale (for example `UAH 1,199.00`). */
export function uah(minorUnits: number): string {
  return new Intl.NumberFormat("en", { style: "currency", currency: "UAH" }).format(
    minorUnits / 100,
  );
}

/** What a checkout page keeps in `sessionStorage` between attempts: an idempotency key and a hash, nothing personal. */
export async function storedAttempt(page: Page): Promise<string | null> {
  return page.evaluate(() => window.sessionStorage.getItem("fluxkit.checkoutAttempt"));
}

/**
 * Waits until the page's islands are interactive. The header's cart badge shows a count only after the browser has hydrated
 * and read the cart, so it doubles as the signal: a form filled or submitted before it would be handled by the browser
 * instead of by the page's own code.
 */
export async function waitForHydration(page: Page): Promise<void> {
  // The cart count appears once the session provider has hydrated; its words follow the page's locale (en or uk).
  await expect(
    page.getByRole("link", { name: /Cart.*\d+ items? in the cart|Кошик.*\d+ товар\S* у кошику/ }),
  ).toBeVisible();
}

/**
 * Opens the header's language links: inside the main menu below `sm`, otherwise in their own disclosure. A header without
 * a menu keeps the language disclosure at every width.
 */
export async function openLanguageMenu(page: Page): Promise<void> {
  const banner = page.getByRole("banner");
  const language = banner.getByRole("button", { name: /^(Site language|Мова сайту):/ });
  if (await language.isVisible()) {
    await language.click();
  } else {
    const menu = banner.getByRole("button", { name: /^(Menu|Меню)$/ });
    if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
  }
}

/** Opens the header's account menu: "Account menu" for a guest, "Account: <first name>" for a customer. */
export async function openAccountMenu(
  page: Page,
  name: string | RegExp = "Account menu",
): Promise<void> {
  await page.getByRole("banner").getByRole("button", { name }).click();
}

/** The value of a row of the order summary or the totals (`<dt>` label, `<dd>` value next to it). */
export function rowValue(region: Locator, label: string): Locator {
  return region
    .getByRole("term")
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::*[1]");
}

/**
 * The sort of a faceted list (`sort-menu.tsx`, plan 2026-11-13-storefront-ui-round-4 B): a disclosure whose summary is a button
 * named by the visible "Sort by" text and the current sort ("Sort by Newest").
 */
export function sortButton(page: Page): Locator {
  return page.getByRole("button", { name: /^Sort by / });
}

/** The sort's panel: its links, one per sort, the current one `aria-current`. */
export function sortPanel(page: Page): Locator {
  return page
    .locator("details")
    .filter({ has: sortButton(page) })
    .getByRole("list");
}

/** Chooses a sort by its English name: opens the panel and follows that sort's link. */
export async function chooseSort(page: Page, name: string): Promise<void> {
  await sortButton(page).click();
  await sortPanel(page).getByRole("link", { name, exact: true }).click();
}
