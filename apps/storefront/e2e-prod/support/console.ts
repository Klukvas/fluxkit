import type { Page } from "@playwright/test";

const unauthorizedResource =
  "Failed to load resource: the server responded with a status of 401 (Unauthorized)";

export function collectBrowserErrors(page: Page, baseURL: string): () => string[] {
  const probeURL = new URL("/store/account/me", baseURL).href;
  const errors: string[] = [];
  const candidateMessages: string[] = [];
  let confirmedProbes = 0;
  let ambiguousUnauthorizedResponse = false;

  page.on("response", (response) => {
    if (response.url() !== probeURL || response.status() !== 401) return;
    if (response.request().method() === "GET") confirmedProbes++;
    else ambiguousUnauthorizedResponse = true;
  });
  page.on("console", (entry) => {
    if (entry.type() !== "error") return;
    if (
      entry.location().url === probeURL &&
      entry.text() === unauthorizedResource &&
      entry.args().length === 0
    )
      candidateMessages.push(entry.text());
    else errors.push(entry.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  // Chromium may deliver its network log before the matching Playwright response event.
  return () => [
    ...errors,
    ...candidateMessages.slice(ambiguousUnauthorizedResponse ? 0 : confirmedProbes),
  ];
}
