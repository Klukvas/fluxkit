import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { StoreApi } from "../support/api.ts";
import { E2E_ORIGIN, clientMarker } from "../support/env.ts";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";
import { inLocale, linksTo, mailCount, newestLink } from "../support/mailbox.ts";

const OLD_PASSWORD = "the old e2e password 123";
const NEW_PASSWORD = "the brand new e2e password 456";
/** A well-formed token no mail ever held: the API answers `invalid_or_expired` for it. */
const UNKNOWN_TOKEN = "Zm9yLXRlc3RzLW9ubHktbm90LWEtcmVhbC10b2tlbi0wMDAw";

/** Opens a verification link and presses its confirm button (the page sends nothing before the press). */
async function confirmVerificationLink(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(
    page.getByRole("heading", { level: 1, name: "Confirm your email address" }),
  ).toBeVisible();
  await waitForHydration(page);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
}

/** The visible text of the page's `main`, for comparing two answers word for word. */
async function mainText(page: Page): Promise<string> {
  return (await page.locator("main").innerText()).replace(/\s+/g, " ").trim();
}

test("verification brings past and later guest orders into the account without breaking the guest link", async ({
  browser,
  page,
  shopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "attach");
  async function placeGuest(api: StoreApi) {
    const item = await api.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
    await api.addToCart(item.id, 1);
    return api.checkout({ email, idempotencyKey: randomUUID(), shipping: true });
  }

  const first = await placeGuest(shopper);
  if (first.accessToken === undefined) throw new Error("Missing guest access token");
  const guestLink = `/en/order/${first.number}#t=${first.accessToken}`;
  await shopper.register(email, OLD_PASSWORD);
  await confirmVerificationLink(page, inLocale(await newestLink(email, "verify-email"), "en"));
  const orders = page.getByRole("link", {
    name: "Orders you placed as a guest with this email now appear in your orders.",
  });
  await expect(orders).toBeVisible();
  await orders.click();
  await expect(page).toHaveURL(/\/en\/account\/orders$/);
  const orderLink = (number: string) =>
    page.getByRole("link", { name: `Order ${number}`, exact: true });
  await expect(orderLink(first.number)).toBeVisible();

  const guestContext = await browser.newContext({
    baseURL: E2E_ORIGIN,
    extraHTTPHeaders: {
      "x-e2e-client": clientMarker(testInfo.testId, testInfo.retry, "guest-link"),
    },
  });
  try {
    const guestPage = await guestContext.newPage();
    await guestPage.goto(guestLink);
    await expect(
      guestPage.getByRole("heading", {
        level: 1,
        name: `Order ${first.number}`,
      }),
    ).toBeVisible();

    const later = await placeGuest(new StoreApi(guestPage.request));
    expect(later.accessToken).toBeDefined();
    // Keep the account session open so only the post-checkout task can attach this order.
    await expect(async () => {
      await page.reload();
      await expect(orderLink(later.number)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
  } finally {
    await guestContext.close();
  }
});

test("forgot password, reset link, new password, sign in: the old password stops working and the link works once", async ({
  page,
  shopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "reset");
  await shopper.register(email, OLD_PASSWORD);
  await shopper.logout();

  // From the sign-in page: the link is there because the shop sends email.
  await page.goto("/en/account/login");
  await waitForHydration(page);
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(page).toHaveURL(/\/en\/account\/forgot-password$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Forgot your password?" }),
  ).toBeVisible();
  await waitForHydration(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send the link" }).click();

  // The neutral answer takes the focus; it names no address and no account.
  const sent = page.getByRole("heading", { level: 1, name: "Check your email" });
  await expect(sent).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "If an account exists" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(email);

  // The mail the fake provider captured: open its link.
  const link = await newestLink(email, "reset-password");
  expect(link.locale).toBe("en");
  await page.goto(link.url);
  await expect(page.getByRole("heading", { level: 1, name: "Set a new password" })).toBeVisible();
  // The token is out of the address bar at once, and out of the history entry too.
  await expect(page).toHaveURL(/\/en\/account\/reset-password$/);
  expect(page.url()).not.toContain("#");
  expect(await page.evaluate(() => window.location.hash)).toBe("");

  // A mismatch is caught in the form (no request), the API's policy is shown on the field.
  const newPassword = page.getByLabel("New password", { exact: true });
  const repeat = page.getByLabel("Repeat the new password", { exact: true });
  await newPassword.fill(NEW_PASSWORD);
  await repeat.fill(`${NEW_PASSWORD}x`);
  await page.getByRole("button", { name: "Save the new password" }).click();
  await expect(page.getByText("The passwords do not match.").first()).toBeVisible();
  await expect(repeat).toBeFocused();
  await expect(repeat).toHaveAttribute("aria-invalid", "true");
  await newPassword.fill("short");
  await repeat.fill("short");
  await page.getByRole("button", { name: "Save the new password" }).click();
  await expect(page.getByText("The value is too short.").first()).toBeVisible();
  await expect(newPassword).toBeFocused();

  // The right one: neutral confirmation, no automatic sign-in, a link to the sign-in page.
  await newPassword.fill(NEW_PASSWORD);
  await repeat.fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Save the new password" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Password changed" })).toBeFocused();
  await expect(page.getByRole("button", { name: /^Account:/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Go to sign in" }).click();
  const signIn = page.getByRole("dialog", { name: "Sign in", exact: true });
  await expect(signIn).toBeVisible();

  // The old password no longer works; the new one does.
  await signIn.getByLabel("Email", { exact: true }).fill(email);
  await signIn.getByLabel("Password", { exact: true }).fill(OLD_PASSWORD);
  await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(signIn.getByText("The email or password is not correct.")).toBeVisible();
  await signIn.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
  await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/account$/);
  await expect(page.getByRole("button", { name: "Account: Api" })).toBeVisible();

  // The link is single use. The page cannot know that before the API says so: the form shows, the submit turns it into the
  // one "does not work" state (no sign-in link was followed, so the shopper is still signed in with the new password).
  await page.goto(link.url);
  await expect(page.getByRole("heading", { level: 1, name: "Set a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill(`${NEW_PASSWORD}2`);
  await page.getByLabel("Repeat the new password", { exact: true }).fill(`${NEW_PASSWORD}2`);
  await page.getByRole("button", { name: "Save the new password" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "This link does not work" }),
  ).toBeFocused();
  await expect(page.getByRole("link", { name: "Request a new link" })).toHaveAttribute(
    "href",
    "/en/account/forgot-password",
  );
  await expect(page).toHaveURL(/\/en\/account\/reset-password$/);
});

test("the forgot-password answer is the same for an address with an account and one without, and only the first gets a mail", async ({
  page,
  shopper,
}, testInfo) => {
  const known = uniqueEmail(testInfo, "known");
  const unknown = uniqueEmail(testInfo, "unknown");
  await shopper.register(known, OLD_PASSWORD);
  await shopper.logout();
  const answers: string[] = [];
  for (const address of [known, unknown]) {
    await page.goto("/en/account/forgot-password");
    await waitForHydration(page);
    await page.getByLabel("Email", { exact: true }).fill(address);
    await page.getByRole("button", { name: "Send the link" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeFocused();
    answers.push(await mainText(page));
  }
  expect(answers[1]).toBe(answers[0]);
  expect(answers[0]).not.toContain("@");
  // The mail of the known address arrives; the unknown one never gets any.
  await newestLink(known, "reset-password");
  expect(mailCount(unknown)).toBe(0);
});

test("a reset link that is missing, malformed or unknown shows the one 'does not work' state, and the fragment is scrubbed anyway", async ({
  page,
}) => {
  await page.goto("/en/account/reset-password");
  await expect(
    page.getByRole("heading", { level: 1, name: "This link does not work" }),
  ).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);

  await page.goto("/en/account/reset-password#t=not%20a%20token");
  await expect(
    page.getByRole("heading", { level: 1, name: "This link does not work" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/en\/account\/reset-password$/);

  // Well formed but unknown: the form is shown, and the API's answer turns it into the same state.
  await page.goto(`/uk/account/reset-password#t=${UNKNOWN_TOKEN}`);
  await expect(page.getByRole("heading", { level: 1, name: "Новий пароль" })).toBeVisible();
  await expect(page).toHaveURL(/\/uk\/account\/reset-password$/);
  await page.getByLabel("Новий пароль", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Повторіть новий пароль", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Зберегти новий пароль" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Посилання не працює" })).toBeFocused();
  await expect(page.getByRole("link", { name: "Запросити нове посилання" })).toBeVisible();
});

test("email verification: the notice, send again, the newest link confirms, the older one is replaced, a used link stays harmless", async ({
  page,
  shopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "verify");
  // Registering mails the first link and signs the browser in (the page shares the cookie jar).
  await shopper.register(email, OLD_PASSWORD);
  const first = await newestLink(email, "verify-email");

  await page.goto("/en/account");
  await expect(page.getByText("Confirm your email address")).toBeVisible();
  await page.getByRole("button", { name: "Send the link again" }).click();
  await expect(page.getByText("A new link was sent. Older links no longer work.")).toBeVisible();
  const second = await newestLink(email, "verify-email", 2);
  expect(second.token).not.toBe(first.token);

  // The older link was replaced: signed in, after the press the page offers a new one.
  await confirmVerificationLink(page, inLocale(first, "en"));
  await expect(
    page.getByRole("heading", { level: 1, name: "This link does not work" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/en\/account\/verify-email$/);
  await expect(page.getByRole("button", { name: "Send the link again" })).toBeVisible();

  // The newest one confirms, once, and only when the button is pressed (email review F4); the fragment is gone.
  const confirms: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/store/account/verify-email")) confirms.push(request.method());
  });
  await page.goto(inLocale(second, "en"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Confirm your email address" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/en\/account\/verify-email$/);
  await page.waitForLoadState("networkidle");
  expect(confirms).toEqual([]);
  await waitForHydration(page);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Email address confirmed" }),
  ).toBeFocused();
  expect(confirms).toEqual(["POST"]);

  // The notice is gone from the account page and the address is marked confirmed.
  await page.getByRole("link", { name: "Go to my account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "My account" })).toBeVisible();
  await expect(page.getByText("Confirm your email address")).toHaveCount(0);
  await expect(page.getByText("Email address confirmed")).toBeVisible();

  // A used link of a verified customer is not an error.
  await confirmVerificationLink(page, inLocale(second, "en"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Email address confirmed" }),
  ).toBeVisible();
  // The API also treats a replaced link as used once its own account is session-confirmed.
  await confirmVerificationLink(page, inLocale(first, "en"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Email address confirmed" }),
  ).toBeVisible();
  expect(linksTo(email, "verify-email")).toHaveLength(2);
});

test("a missing verification link offers to sign in and request a new one", async ({ page }) => {
  await page.goto("/en/account/verify-email");
  await expect(
    page.getByRole("heading", { level: 1, name: "This link does not work" }),
  ).toBeVisible();
  await expect(page.getByText("Sign in to request a new link.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in", exact: true }).last()).toHaveAttribute(
    "href",
    /^\/en\/account\/login/,
  );
  await expect(page).toHaveURL(/\/en\/account\/verify-email$/);
});

async function signInForVerification(page: Page, email: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Sign in", exact: true });
  await expect(dialog.getByRole("heading", { name: "Sign in", exact: true })).toBeFocused();
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(OLD_PASSWORD);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`Signed in as ${email}`, { exact: true })).toBeVisible();
}

function verificationResponse(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/store/account/verify-email" &&
      response.request().method() === "POST",
  );
}

test("a signed-out shopper can switch from the wrong account and confirm after opening the link only once", async ({
  page,
  shopper,
}, testInfo) => {
  const rightEmail = uniqueEmail(testInfo, "verify-right");
  const wrongEmail = uniqueEmail(testInfo, "verify-wrong");
  await shopper.register(rightEmail, OLD_PASSWORD);
  await shopper.logout();
  await shopper.register(wrongEmail, OLD_PASSWORD);
  await shopper.logout();
  const link = await newestLink(rightEmail, "verify-email");
  const ingress = inLocale(link, "en");
  const scrubbed = new URL("/en/account/verify-email", ingress).href;
  const navigatedUrls: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigatedUrls.push(frame.url());
  });
  let documentRequests = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documentRequests += 1;
  });

  await page.goto(ingress);
  const dialog = page.getByRole("dialog", { name: "Sign in", exact: true });
  await expect(dialog.getByRole("heading", { name: "Sign in", exact: true })).toBeFocused();
  await expect(page).toHaveURL(scrubbed);
  await expect(dialog.getByRole("link", { name: "Create an account" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const signInHeading = page.getByRole("heading", { name: "Sign in to confirm your email" });
  await expect(signInHeading).toBeFocused();
  await page.locator("main").getByRole("button", { name: "Sign in", exact: true }).click();

  await signInForVerification(page, wrongEmail);
  await expect(page.getByRole("heading", { name: "Confirm your email address" })).toBeFocused();
  const wrong = verificationResponse(page);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  expect((await wrong).status()).toBe(400);
  await expect(page.getByRole("heading", { name: "This link does not work" })).toBeFocused();

  await page.getByRole("button", { name: "Not you? Sign out" }).click();
  await signInForVerification(page, rightEmail);
  const right = verificationResponse(page);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  expect((await right).status()).toBe(204);
  await expect(page.getByRole("heading", { name: "Email address confirmed" })).toBeFocused();
  await expect(page).toHaveURL(scrubbed);

  // Next can replace the current URL with the same ingress during hydration. No second document request is allowed,
  // and once the page reports the scrubbed URL, any reappearance of the token is a failure.
  const firstScrub = navigatedUrls.indexOf(scrubbed);
  expect(firstScrub, "observed the fragment scrub in the main frame").toBeGreaterThanOrEqual(0);
  for (const [index, url] of navigatedUrls.entries()) {
    if (url.includes(link.token)) {
      expect(index < firstScrub && url === ingress, `token in navigation #${String(index)}`).toBe(
        true,
      );
    }
  }
  expect(documentRequests).toBe(1);
  const cdp = await page.context().newCDPSession(page);
  const { entries } = await cdp.send("Page.getNavigationHistory");
  for (const entry of entries) expect(entry.url).not.toContain(link.token);
  const browserState = await page.evaluate(() => ({
    historyState: history.state as unknown,
    localStorage: { ...localStorage },
    sessionStorage: { ...sessionStorage },
  }));
  expect(JSON.stringify(browserState)).not.toContain(link.token);
});

test("a 401 during verification opens sign-in again without losing the link", async ({
  page,
  shopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "verify-expired-session");
  await shopper.register(email, OLD_PASSWORD);
  const link = await newestLink(email, "verify-email");
  await page.goto(inLocale(link, "en"));
  await expect(page.getByText(`Signed in as ${email}`, { exact: true })).toBeVisible();

  // Terminate the cookie's session outside the page, so its next protected request discovers the 401.
  await shopper.logout();
  const expired = verificationResponse(page);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  expect((await expired).status()).toBe(401);
  await signInForVerification(page, email);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  await expect(page.getByRole("heading", { name: "Email address confirmed" })).toBeFocused();
  await expect(page).toHaveURL(/\/en\/account\/verify-email$/);
});

test("the three pages send no Referer, and a link's token reaches no URL, header, console line or request but the confirm call", async ({
  page,
  shopper,
}, testInfo) => {
  const email = uniqueEmail(testInfo, "hygiene");
  await shopper.register(email, OLD_PASSWORD);
  await shopper.logout();
  await page.request.post("/store/account/password-reset", {
    headers: { "X-Fluxkit-CSRF": "1" },
    data: { email, locale: "en" },
  });
  const link = await newestLink(email, "reset-password");

  for (const route of ["forgot-password", "reset-password", "verify-email"]) {
    const response = await page.goto(`/en/account/${route}`);
    expect(response?.headers()["referrer-policy"], route).toBe("no-referrer");
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  }

  const urls: string[] = [];
  const bodies: { url: string; body: string | null }[] = [];
  const consoleLines: string[] = [];
  page.on("request", (request) => {
    urls.push(request.url());
    bodies.push({ url: request.url(), body: request.postData() });
  });
  page.on("console", (message) => consoleLines.push(message.text()));
  page.on("pageerror", (error) => consoleLines.push(error.message));
  const html = await (await page.request.get(link.url)).text();
  expect(html).not.toContain(link.token);

  await page.goto(link.url);
  await expect(page.getByRole("heading", { level: 1, name: "Set a new password" })).toBeVisible();
  await expect(page).toHaveURL(/\/en\/account\/reset-password$/);
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Repeat the new password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Save the new password" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Password changed" })).toBeVisible();

  // Page requests (documents, scripts, API calls) carry the token only where the confirm call's body does.
  for (const url of urls.filter(
    (candidate) => !candidate.endsWith(link.url.split("#")[0] as string),
  )) {
    expect(url).not.toContain(link.token);
  }
  const carriers = bodies.filter((entry) => entry.body?.includes(link.token) === true);
  expect(carriers.map((entry) => new URL(entry.url).pathname)).toEqual([
    "/store/account/password-reset/confirm",
  ]);
  for (const line of consoleLines) {
    expect(line).not.toContain(link.token);
    expect(line).not.toContain(NEW_PASSWORD);
  }
  expect(await page.title()).not.toContain(link.token);
  expect(JSON.stringify(await page.context().cookies())).not.toContain(link.token);
  expect(
    await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
  ).not.toContain(link.token);
});
