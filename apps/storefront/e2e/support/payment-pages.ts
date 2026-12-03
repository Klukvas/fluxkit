import type { Page } from "@playwright/test";

export const PROVIDER_HOST = "https://pay.fake.invalid";

/** Answers the provider's host with a stub page, so the redirect has somewhere to land and nothing leaves the machine. */
export async function stubProviderPages(page: Page): Promise<string[]> {
  const visited: string[] = [];
  await page.route(`${PROVIDER_HOST}/**`, async (route) => {
    visited.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>Stub provider</title><h1>Stub provider page</h1>",
    });
  });
  return visited;
}

export interface CreatedAnswer {
  paymentId: string;
  status: string;
  redirectUrl: string;
}

/**
 * Lets the create call through to the REAL API and keeps its answer. The browser leaves for the provider's page as soon as
 * the answer arrives, and a response body that is read after that navigation is gone, so the test reads it here.
 */
export async function captureCreate(
  page: Page,
  pathEnd: string | RegExp,
): Promise<() => Promise<CreatedAnswer>> {
  let answer: ((value: CreatedAnswer) => void) | null = null;
  const captured = new Promise<CreatedAnswer>((resolve) => {
    answer = resolve;
  });
  await page.route(typeof pathEnd === "string" ? `**${pathEnd}` : pathEnd, async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    answer?.((await response.json()) as CreatedAnswer);
    await route.fulfill({ response });
  });
  return () => captured;
}

/** Use after registering stubProviderPages, when the test needs the order details after a successful card checkout. */
export async function returnFromProvider(page: Page): Promise<void> {
  await page.getByRole("heading", { name: "Stub provider page" }).waitFor();
  await page.goBack();
}

/** Browser-level API stub for specs that need the placed order without a live invoice (e.g. method changes). */
export async function stubUnavailablePayment(
  page: Page,
  path: string | RegExp = "**/store/orders/payments",
): Promise<void> {
  await page.route(path, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: {
        type: "about:blank",
        title: "Problem",
        status: 409,
        code: "rule_violation",
        rule: "payment_not_available",
        detail: "Stub: payment not available",
      },
    }),
  );
}
