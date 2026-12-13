import type { Page, Route } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import {
  fillCheckoutForm,
  fillContactDetails,
  openCheckoutSection,
  waitForCheckoutSections,
  waitForHydration,
} from "../support/flows.ts";
import { returnFromProvider, stubProviderPages } from "../support/payment-pages.ts";

const header = (page: Page, id: string) => page.locator(`#checkout-section-${id}-header`);
const panel = (page: Page, name: string) =>
  page.getByRole("region", { name: new RegExp(`^\\d+\\. ${name}$`) });
const place = (page: Page) => page.getByRole("button", { name: "Place the order", exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

function gate() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}
function validation(route: Route, paths: string[]) {
  return route.fulfill({
    status: 400,
    contentType: "application/problem+json",
    body: JSON.stringify({
      type: "about:blank",
      title: "Validation failed",
      status: 400,
      code: "validation_failed",
      detail: "Browser fixture",
      errors: paths.map((path) => ({ path, code: "empty" })),
    }),
  });
}

// Browser-level stubs below isolate UI timing. Fixtures, cart, discovery and the successful placements use the real stack.
test("locked panels, Continue validation, one visible region, summaries and preserved mounted values", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  await page.goto("/en/checkout");
  await waitForHydration(page);
  await waitForCheckoutSections(page);
  await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
  await expect(header(page, "delivery")).toHaveAttribute("aria-disabled", "true");
  await expect(header(page, "delivery")).toHaveAccessibleDescription(
    "Fill in the previous section first",
  );
  await header(page, "delivery").focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
  await panel(page, "Contact details")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(field(page, "Email")).toBeFocused();
  await expect(field(page, "Email")).toHaveAttribute("aria-invalid", "true");
  await field(page, "Email").fill(uniqueEmail(testInfo, "sections"));
  await field(page, "Phone").fill("123");
  await field(page, "First name").fill("Olena");
  await field(page, "Last name").fill("Shevchenko");
  await panel(page, "Contact details")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(field(page, "Phone")).toBeFocused();
  await field(page, "Phone").fill("0501234567");
  await panel(page, "Contact details")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(header(page, "delivery")).toBeFocused();
  await expect(header(page, "contact")).toHaveAccessibleName("1. Contact details Edit");
  await expect(header(page, "contact")).toHaveAccessibleDescription(
    /Olena Shevchenko, \+380 \(50\) 123-45-67/,
  );
  await expect(page.locator("#checkout-section-contact-content")).toHaveAttribute("hidden", "");
  await expect(field(page, "Email")).toBeAttached();
  await expect(field(page, "Email")).toBeHidden();
  await field(page, "City").fill("Kyiv");
  await field(page, "Street and house number").fill("Street 1");
  await panel(page, "Delivery")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(header(page, "payment")).toBeFocused();
  await expect(header(page, "delivery")).toHaveAccessibleName("2. Delivery Edit");
  await expect(header(page, "delivery")).toHaveAccessibleDescription("Street 1, Kyiv");
  await openCheckoutSection(page, "Contact details");
  await expect(header(page, "contact")).toBeFocused();
  // Continue skips the already complete Delivery; no automatic opening while typing.
  await field(page, "First name").fill("Iryna");
  await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
  await panel(page, "Contact details")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(header(page, "payment")).toBeFocused();
  await expect(field(page, "City")).toHaveValue("Kyiv");
  await expect(page.locator('button[id^="checkout-section-"][aria-expanded="true"]')).toHaveCount(
    1,
  );
});

for (const activation of ["click", "Enter"] as const) {
  test(`${activation} submit reveals the first invalid section before focus; every error link opens its own panel`, async ({
    page,
    shopper,
  }, testInfo) => {
    const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
    await shopper.addToCart(item.id, 1);
    await page.goto("/en/checkout");
    await fillCheckoutForm(page, { email: uniqueEmail(testInfo, activation) });
    await openCheckoutSection(page, "Delivery");
    await field(page, "Street and house number").fill("");
    await openCheckoutSection(page, "Contact details");
    await field(page, "First name").fill("");
    let requests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/store/checkout") requests += 1;
    });
    const submit = async () => {
      if (activation === "click") await place(page).click();
      else await field(page, "Last name").press("Enter");
    };
    await submit();
    await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
    await expect(field(page, "First name")).toBeFocused();
    await page.locator('a[href="#checkout-shippingAddress-line1"]').click();
    await expect(header(page, "delivery")).toHaveAttribute("aria-expanded", "true");
    await expect(field(page, "Street and house number")).toBeFocused();
    await page.locator('a[href="#checkout-firstName"]').click();
    await expect(field(page, "First name")).toBeFocused();
    // A second failure object with identical errors navigates and focuses again.
    await submit();
    await expect(field(page, "First name")).toBeFocused();
    await expect(page.locator('button[id^="checkout-section-"][aria-expanded="true"]')).toHaveCount(
      1,
    );
    expect(requests).toBe(0);
  });
}

test("an error link on a phone leaves the field's label below the sticky header, with the input focused", async ({
  page,
  shopper,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "label-visible") });
  await openCheckoutSection(page, "Contact details");
  await field(page, "First name").fill("");
  await field(page, "Phone").fill("1");
  await place(page).click();
  // A hint sits between the phone's label and its input: the label must still be visible, not only the input.
  for (const [href, name] of [
    ["#checkout-firstName", "First name"],
    ["#checkout-phone", "Phone"],
  ] as const) {
    const link = page.locator(`a[href="${href}"]`);
    await expect(link).toBeVisible();
    await link.click();
    await expect(field(page, name)).toBeFocused();
    // The reveal scrolls smoothly: poll until it has settled.
    await expect
      .poll(
        async () => {
          const headerBottom = await page
            .getByRole("banner")
            .evaluate((element) => element.getBoundingClientRect().bottom);
          const labelTop = await page
            .locator(`label[for="${href.slice(1)}"]`)
            .evaluate((element) => element.getBoundingClientRect().top);
          return labelTop - headerBottom;
        },
        { message: `${name} label under the header` },
      )
      .toBeGreaterThanOrEqual(-1);
  }
});

test("focusAfterFailure leaves the first invalid field's label under the sticky header after a failed submit on a phone", async ({
  page,
  shopper,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "label-after-submit") });
  await openCheckoutSection(page, "Contact details");
  await field(page, "First name").fill("");
  await place(page).click();
  await expect(field(page, "First name")).toBeFocused();
  await expect
    .poll(async () => {
      const headerBottom = await page
        .getByRole("banner")
        .evaluate((element) => element.getBoundingClientRect().bottom);
      const labelTop = await page
        .locator('label[for="checkout-firstName"]')
        .evaluate((element) => element.getBoundingClientRect().top);
      return labelTop - headerBottom;
    })
    .toBeGreaterThanOrEqual(-1);
});

test("Delivery Continue preserves earlier Contact errors after following the Street error link", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "continue-earlier-errors") });
  await openCheckoutSection(page, "Delivery");
  await field(page, "Street and house number").fill("");
  await openCheckoutSection(page, "Contact details");
  await field(page, "First name").fill("");
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/store/checkout") requests += 1;
  });
  await place(page).focus();
  await page.keyboard.press("Enter");
  await expect(field(page, "First name")).toBeFocused();
  const streetError = page.locator('a[href="#checkout-shippingAddress-line1"]');
  const firstNameError = page.locator('a[href="#checkout-firstName"]');
  await streetError.click();
  await expect(field(page, "Street and house number")).toBeFocused();
  // Both incomplete sections remain in the summary, even when Continue is pressed from Delivery.
  await panel(page, "Delivery")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(field(page, "First name")).toBeFocused();
  await expect(firstNameError).toBeVisible();
  await expect(streetError).toBeVisible();
  await streetError.click();
  await field(page, "Street and house number").fill("Street 1");
  await panel(page, "Delivery")
    .getByRole("button", { name: /^Continue to / })
    .click();
  await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
  await expect(field(page, "First name")).toBeFocused();
  await expect(firstNameError).toBeVisible();
  await expect(streetError).toHaveCount(0);
  await expect(header(page, "payment")).toHaveAttribute("aria-expanded", "false");
  expect(requests).toBe(0);
});

test("opening a section after reload retries a lost header click", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "retry-header") });
  await page.reload();
  await expect(header(page, "payment")).toHaveAttribute("aria-expanded", "true");
  // Simulate one early click not reaching React; the helper must retry the action, not just its assertion.
  await header(page, "contact").evaluate((element) => {
    element.addEventListener("click", (event) => event.stopImmediatePropagation(), { once: true });
  });
  await openCheckoutSection(page, "Contact details");
  await expect(field(page, "First name")).toBeVisible();
  await expect(field(page, "First name")).toHaveValue("Olena");
});

test("a server failure navigates once; Edit wins until another submit fails", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  await page.route("**/store/checkout", (route) => validation(route, ["shippingAddress.line1"]));
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "server-field") });
  await place(page).click();
  await expect(header(page, "delivery")).toHaveAttribute("aria-expanded", "true");
  await expect(field(page, "Street and house number")).toBeFocused();
  await openCheckoutSection(page, "Contact details");
  await field(page, "First name").fill("Iryna");
  await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
  await expect(field(page, "First name")).toBeFocused();
  await place(page).click();
  await expect(header(page, "delivery")).toHaveAttribute("aria-expanded", "true");
  await expect(field(page, "Street and house number")).toBeFocused();
});

test("payment rejection opens Payment from Contact, and blocked submits open the first incomplete section", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-e-book", "DEMO-E-BOOK");
  await shopper.addToCart(item.id, 1);
  let requests = 0;
  await page.route("**/store/checkout", (route) => {
    requests += 1;
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "about:blank",
        title: "Rule violation",
        status: 409,
        code: "rule_violation",
        rule: "payment_method_unavailable",
        detail: "Browser fixture",
      }),
    });
  });
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "reject-section") });
  await expect(place(page)).toBeEnabled();
  await openCheckoutSection(page, "Contact details");
  await place(page).click();
  await expect(header(page, "payment")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#checkout-payment-error")).toBeFocused();
  await openCheckoutSection(page, "Contact details");
  // aria-disabled submit stays keyboard reachable, but never sends while a fresh payment choice is needed.
  await place(page).focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "payment")).toHaveAttribute("aria-expanded", "true");
  expect(requests).toBe(1);
  await openCheckoutSection(page, "Contact details");
  await field(page, "First name").fill("");
  await place(page).focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
  expect(requests).toBe(1);
});

test("pending placement disables every header and Continue", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-e-book", "DEMO-E-BOOK");
  await shopper.addToCart(item.id, 1);
  const held = gate();
  await page.route("**/store/checkout", async (route) => {
    await held.promise;
    await route.continue();
  });
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "pending-sections") });
  await expect(place(page)).toBeEnabled();
  await openCheckoutSection(page, "Contact details");
  await stubProviderPages(page);
  try {
    await place(page).click();
    await expect(page.getByRole("button", { name: "Placing the order" })).toBeDisabled();
    for (const id of ["contact", "payment"]) await expect(header(page, id)).toBeDisabled();
    await expect(
      panel(page, "Contact details").getByRole("button", { name: /^Continue to / }),
    ).toBeDisabled();
  } finally {
    held.release();
  }
  await returnFromProvider(page);
  await expect(page).toHaveURL(/\/en\/order\/[^#?]+#t=/);
});

for (const interaction of [null, "typing", "header", "continue"] as const) {
  test(`delayed shipping and session prefill: ${interaction === null ? "a returning customer starts in Delivery" : `${interaction} cancels the automatic opening`}`, async ({
    page,
    shopper,
  }, testInfo) => {
    await shopper.register(uniqueEmail(testInfo, "returning"), "a long e2e password 123");
    const updated = await page.request.patch("/store/account/me", {
      headers: { "X-Fluxkit-CSRF": "1" },
      data: { phone: "+380501234567" },
    });
    expect(updated.status()).toBe(200);
    const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
    await shopper.addToCart(item.id, 1);
    const session = gate();
    const shipping = gate();
    await page.route("**/store/account/me", async (route) => {
      await session.promise;
      await route.continue();
    });
    await page.route("**/store/shipping/options**", async (route) => {
      await shipping.promise;
      await route.continue();
    });
    await page.goto("/en/checkout");
    await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
    // These cases intentionally interact before initialization, while both responses are held.
    await expect(page.locator("[data-sections-ready]")).toHaveCount(0);
    try {
      if (interaction === "typing") await field(page, "First name").fill("Shopper typed");
      if (interaction === "header") {
        await header(page, "contact").focus();
        await page.keyboard.press("Enter");
      }
      if (interaction === "continue") {
        await panel(page, "Contact details")
          .getByRole("button", { name: /^Continue to / })
          .click();
      }
      if (interaction !== null) await waitForCheckoutSections(page);
      session.release();
      await expect(field(page, "Phone")).toHaveValue("(50) 123-45-67");
      await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
      shipping.release();
      await waitForCheckoutSections(page);
      if (interaction !== null) {
        await expect(field(page, "Country")).toBeAttached();
        await expect(header(page, "contact")).toHaveAttribute("aria-expanded", "true");
        await expect(field(page, "First name")).toHaveValue(
          interaction === "typing" ? "Shopper typed" : "Api",
        );
      } else {
        await expect(header(page, "delivery")).toHaveAttribute("aria-expanded", "true");
        await expect(field(page, "First name")).toHaveValue("Api");
      }
    } finally {
      session.release();
      shipping.release();
    }
  });
}

test("Delivery Continue waits for a shipping re-read, preserving the chosen panel", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(item.id, 1);
  const shipping = gate();
  await page.route("**/store/shipping/options**", async (route) => {
    await shipping.promise;
    await route.continue();
  });
  await page.goto("/en/checkout");
  try {
    // Focus deliberately cancels initialization before shipping settles; the normal helper waits for that choice.
    await waitForHydration(page);
    await field(page, "Email").focus();
    await fillContactDetails(page, { email: uniqueEmail(testInfo, "shipping-load") });
    const next = panel(page, "Delivery").getByRole("button", { name: /^Continue to / });
    await expect(next).toBeDisabled();
    await expect(next).toHaveAccessibleDescription("Loading the delivery options");
    await expect(header(page, "delivery")).toHaveAttribute("aria-expanded", "true");
  } finally {
    shipping.release();
  }
  await expect(
    panel(page, "Delivery").getByRole("button", { name: /^Continue to / }),
  ).toBeEnabled();
});

test("a complete restored draft starts at Payment; a digital cart has no Delivery", async ({
  page,
  shopper,
}, testInfo) => {
  const item = await shopper.variantBySku("demo-e-book", "DEMO-E-BOOK");
  await shopper.addToCart(item.id, 1);
  await page.goto("/en/checkout");
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "digital-sections") });
  await expect(header(page, "delivery")).toHaveCount(0);
  await openCheckoutSection(page, "Contact details");
  await expect(
    page.getByText("Nothing in your cart needs shipping, so no address is needed."),
  ).toBeVisible();
  await page.reload();
  await expect(header(page, "payment")).toHaveAttribute("aria-expanded", "true");
  await expect(field(page, "Email")).toBeHidden();
  await openCheckoutSection(page, "Contact details");
  await expect(field(page, "First name")).toHaveValue("Olena");
});
