import { hasTouch, mobileField, activate, choose } from "./mobile.ts";
import type { Cart, PaymentMethods, ShippingOptions } from "@fluxkit/api-client";
import type { Locator, Page, Response } from "@playwright/test";
import { expect, test, type SmokeFixture } from "./fixtures.ts";
import type { Identity } from "./ledger.ts";
import { message, type SmokeLocale as Locale } from "./messages.ts";

export async function expectCartBadge(page: Page, count: number, locale: Locale): Promise<void> {
  const suffix = new Intl.PluralRules(locale).select(count);
  const words = message(locale, `nav.cart.items.${suffix}`, { count });
  await expect(
    page.getByRole("banner").getByRole("link", {
      name: new RegExp(`${escapeRegex(message(locale, "nav.cart"))}.*${escapeRegex(words)}`),
    }),
  ).toBeVisible();
}

export async function waitForShop(page: Page, locale: Locale): Promise<void> {
  await expect(
    page.getByRole("banner").getByRole("link", {
      name: new RegExp(`${escapeRegex(message(locale, "nav.cart"))}.*\\d`),
    }),
  ).toBeVisible();
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The API can finish before router.replace commits its destination. */
export async function waitForAccountOverview(page: Page, locale: Locale): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/${locale}/account$`));
  await expect(
    page.getByRole("heading", { level: 1, name: message(locale, "account.title"), exact: true }),
  ).toBeVisible();
}

export async function registerThroughUi(
  page: Page,
  smoke: SmokeFixture,
  identity: Identity,
  locale: Locale,
): Promise<void> {
  await page.goto(`/${locale}/account/register`);
  await waitForShop(page, locale);
  const email = page.getByLabel(message(locale, "account.field.email"), { exact: true });
  if (await hasTouch(page)) await mobileField(email, "email");
  await email.fill(identity.email);
  await page
    .getByLabel(message(locale, "account.field.password"), { exact: true })
    .fill(identity.password);
  const [response] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === "POST" &&
        new URL(answer.url()).pathname === "/store/account/register",
    ),
    activate(
      page.getByRole("button", { name: message(locale, "account.register.submit"), exact: true }),
    ),
  ]);
  expect(response.status()).toBe(201);
  await waitForAccountOverview(page, locale);
  await expect(page.getByRole("main")).toContainText(identity.email);
  const profile = await smoke.api.fetch("/store/account/me", {
    method: "PATCH",
    data: { firstName: identity.firstName, lastName: identity.lastName, phone: identity.phone },
  });
  expect(profile.status()).toBe(200);
}

export async function signInThroughUi(
  page: Page,
  identity: Identity,
  locale: Locale,
  password = identity.password,
): Promise<number> {
  await page.goto(`/${locale}/account/login`);
  await waitForShop(page, locale);
  await page
    .getByLabel(message(locale, "account.field.email"), { exact: true })
    .fill(identity.email);
  await page.getByLabel(message(locale, "account.field.password"), { exact: true }).fill(password);
  const [response] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === "POST" &&
        new URL(answer.url()).pathname === "/store/account/login",
    ),
    activate(
      page.getByRole("button", { name: message(locale, "account.login.submit"), exact: true }),
    ),
  ]);
  return response.status();
}

export async function signOutThroughUi(page: Page, locale: Locale): Promise<void> {
  await page.goto(`/${locale}/account`);
  await expect(
    page.getByRole("heading", { level: 1, name: message(locale, "account.title") }),
  ).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse(
      (answer) =>
        answer.request().method() === "POST" &&
        new URL(answer.url()).pathname === "/store/account/logout",
    ),
    activate(
      page
        .getByRole("main")
        .getByRole("button", { name: message(locale, "account.logout"), exact: true }),
    ),
  ]);
  expect(response.status()).toBe(204);
  // The anonymous header renders before the app's home navigation finishes.
  await expect(page).toHaveURL(new RegExp(`/${locale}$`));
  await expect(
    page.getByRole("banner").getByRole("button", {
      name: message(locale, "nav.account.menu"),
      exact: true,
    }),
  ).toBeVisible();
}

export function cartLines(page: Page, locale: Locale): Locator {
  return page.getByRole("list", { name: message(locale, "cart.lines.label"), exact: true });
}

export async function readCart(smoke: SmokeFixture, locale: Locale): Promise<Cart> {
  return smoke.api.json<Cart>(`/store/cart?locale=${locale}`);
}

async function openSection(page: Page, section: "contact" | "delivery" | "payment"): Promise<void> {
  await expect(page.locator('[data-sections-ready="true"]')).toBeVisible();
  const header = page.locator(`#checkout-section-${section}-header`);
  await expect(header).toBeVisible();
  if ((await header.getAttribute("aria-expanded")) !== "true") await activate(header);
  await expect(header).toHaveAttribute("aria-expanded", "true");
}

/** Uses the form for every choice; the discovery API below only reads authoritative availability. */
export async function completeCheckout(
  page: Page,
  smoke: SmokeFixture,
  identity: Identity,
  locale: Locale,
  enterCheckout: () => Promise<unknown> = () => page.goto(`/${locale}/checkout`),
  requiredPayment?: "monobank",
): Promise<void> {
  let observedMethods: Response | undefined;
  const isMethods = (response: Response) =>
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === "/store/checkout/payment-methods";
  const observeMethods = (response: Response) => {
    if (isMethods(response)) observedMethods = response;
  };
  page.on("response", observeMethods);
  try {
    // Observe before the entry action: a client transition may discover methods immediately.
    await enterCheckout();
    await test.step("Fill the contact section with tagged smoke details", async () => {
      await openSection(page, "contact");
      for (const [key, value] of Object.entries({
        email: identity.email,
        phone: identity.phone,
        firstName: identity.firstName,
        lastName: identity.lastName,
      })) {
        await page
          .getByLabel(message(locale, `checkout.field.${key}`), { exact: true })
          .fill(value);
      }
      if (await hasTouch(page)) {
        await mobileField(
          page.getByLabel(message(locale, "checkout.field.email"), { exact: true }),
          "email",
        );
        await mobileField(
          page.getByLabel(message(locale, "checkout.field.phone"), { exact: true }),
          "tel",
        );
      }
      const cart = await readCart(smoke, locale);
      expect(cart.requiresShipping, "The smoke checkout product requires delivery").toBe(true);
      await activate(
        page.getByRole("button", {
          name: message(locale, "checkout.section.continue.delivery"),
          exact: true,
        }),
      );
    });
    await test.step("Choose delivery in the checkout UI", async () => {
      await completeDelivery(page, smoke, locale);
    });
    await test.step("Choose a safe unpaid payment method", async () => {
      await openSection(page, "payment");
      const payment = page.locator("#checkout-section-payment-content");
      await expect(payment.locator('[aria-busy="true"]')).toHaveCount(0);
      const answer =
        observedMethods ?? (await page.waitForResponse(isMethods, { timeout: 15_000 }));
      expect(answer.status(), "Checkout payment method discovery").toBe(200);
      const methods = (await answer.json()) as PaymentMethods;
      const method = requiredPayment
        ? methods.methods.find((entry) => entry.code === requiredPayment && entry.kind === "online")
        : choosePayment(methods.methods);
      if (!method) throw new Error("Monobank is not offered; no order was placed.");
      const radio = page.getByRole("radio", {
        name: message(locale, method.labelKey),
        exact: true,
      });
      if (await radio.count()) await choose(radio);
      else {
        await expect(
          page.getByText(message(locale, method.labelKey), { exact: true }),
        ).toBeVisible();
        const select = page.getByRole("button", {
          name: message(locale, "payment.method.select"),
          exact: true,
        });
        if (await select.isVisible()) await activate(select);
      }
      await expect(
        page.getByText(
          message(
            locale,
            method.kind === "cod" ? "checkout.payment.noteCod" : "checkout.payment.noteOnline",
          ),
          { exact: true },
        ),
      ).toBeVisible();
      if (method.kind === "cod")
        await expect(
          page.getByText(message(locale, "payment.cod.feeNote"), { exact: true }),
        ).toBeVisible();
      await expect(
        page.getByRole("button", { name: message(locale, "checkout.submit"), exact: true }),
      ).toBeEnabled();
    });
  } finally {
    page.off("response", observeMethods);
  }
}

async function completeDelivery(page: Page, smoke: SmokeFixture, locale: Locale): Promise<void> {
  await openSection(page, "delivery");
  const { options } = await smoke.api.json<ShippingOptions>(
    `/store/shipping/options?country=UA&locale=${locale}`,
  );
  const choice = chooseDelivery(options);
  await choose(page.getByRole("radio", { name: new RegExp(`^${escapeRegex(choice.title)}`) }));
  if (choice.kind === "pickup_point") {
    const city = page.getByRole("combobox", {
      name: message(locale, "checkout.shipping.city.label"),
      exact: true,
    });
    await city.fill(locale === "uk" ? "Київ" : "Kyiv");
    await activate(page.getByRole("listbox").getByRole("option").first());
    const point = page.getByRole("combobox", {
      name: message(locale, "checkout.shipping.point.label"),
      exact: true,
    });
    await expect(point).toBeVisible();
    await activate(point);
    await activate(page.getByRole("listbox").getByRole("option").first());
  } else if (choice.kind !== "store_pickup") {
    await page
      .getByRole("combobox", { name: message(locale, "checkout.field.countryCode"), exact: true })
      .selectOption("UA");
    await page.getByLabel(message(locale, "checkout.field.city"), { exact: true }).fill("Київ");
    await page
      .getByLabel(message(locale, "checkout.field.line1"), { exact: true })
      .fill("QA Smoke, 1");
  }
  // The Heisenberg overlay checks this by default; smoke accounts do not need an extra saved address.
  const save = page.getByRole("checkbox", {
    name: message(locale, "savedAddresses.saveAtCheckout"),
    exact: true,
  });
  if (await save.isVisible()) await choose(save, false);
  await activate(
    page.getByRole("button", {
      name: message(locale, "checkout.section.continue.payment"),
      exact: true,
    }),
  );
  await expect(page.locator("#checkout-section-payment-header")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
}

export function choosePayment(
  methods: PaymentMethods["methods"],
): PaymentMethods["methods"][number] {
  const method =
    methods.find((candidate) => candidate.kind === "cod") ??
    methods.find(
      (candidate) =>
        candidate.kind === "online" && ["monobank", "liqpay", "wayforpay"].includes(candidate.code),
    );
  if (method === undefined)
    throw new Error("No known safe unpaid placement method is available; no order was placed.");
  return method;
}

export function chooseDelivery(
  options: ShippingOptions["options"],
): ShippingOptions["options"][number] {
  const available = options.filter((option) => option.available);
  const choice =
    available.find((option) => option.kind === "address") ??
    available.find((option) => option.kind === "pickup_point") ??
    available[0];
  if (choice === undefined)
    throw new Error("No delivery method is available; no order was placed.");
  return choice;
}
