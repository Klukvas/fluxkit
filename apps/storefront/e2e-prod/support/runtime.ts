import { resolve } from "node:path";

export const resultsRoot = resolve(import.meta.dirname, "../../test-results-prod");
export const ledgerRoot = resultsRoot;
export const WRITE_LIMIT = 4;
export const CSRF = { "X-Fluxkit-CSRF": "1" } as const;

export type Runtime = { baseURL: string; emailTemplate: string };

export function runtime(): Runtime {
  const raw = process.env["PROD_SMOKE_BASE_URL"];
  const emailTemplate = process.env["PROD_SMOKE_EMAIL_TEMPLATE"];
  if (!raw || !emailTemplate) {
    throw new Error("Set PROD_SMOKE_BASE_URL and PROD_SMOKE_EMAIL_TEMPLATE (containing {tag}).");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("PROD_SMOKE_BASE_URL must be an HTTPS origin.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error(
      "PROD_SMOKE_BASE_URL must be an HTTPS origin without credentials, path or query.",
    );
  }
  const example = emailTemplate.replaceAll("{tag}", "smoke-example");
  if (
    !emailTemplate.includes("{tag}") ||
    !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(example) ||
    example.length > 200 ||
    /[\r\n]/.test(emailTemplate)
  ) {
    throw new Error("PROD_SMOKE_EMAIL_TEMPLATE must be an email alias containing {tag}.");
  }
  return { baseURL: url.origin, emailTemplate };
}

export function safeURL(baseURL: string, path: string): URL {
  let url: URL;
  try {
    url = new URL(path, baseURL);
  } catch {
    throw new Error("Production smoke refused an invalid URL.");
  }
  if (
    url.origin !== baseURL ||
    url.username ||
    url.password ||
    url.hash ||
    /%|\\/.test(url.pathname)
  ) {
    throw new Error("Production smoke refused an unsafe URL.");
  }
  return url;
}

/** Only known route structure is printable. Dynamic segments may contain credentials or contact data. */
export function requestSummary(method: string, baseURL: string, path: string): string {
  const verb = [
    "GET",
    "HEAD",
    "OPTIONS",
    "POST",
    "PATCH",
    "DELETE",
    "PUT",
    "TRACE",
    "CONNECT",
  ].includes(method)
    ? method
    : "OTHER";
  let url: URL;
  try {
    url = new URL(path, baseURL);
  } catch {
    return `${verb} [invalid-origin] /[redacted]`;
  }
  const origin = ["https:", "http:", "wss:", "ws:"].includes(url.protocol)
    ? url.origin
    : "[invalid-origin]";
  // Match complete static routes: a sensitive value resembling a route word must not escape at another depth.
  const staticRoutes = [
    /^\/$/,
    /^\/(?:uk|en)(?:\/(?:catalog|cart|checkout|search))?$/,
    /^\/(?:uk|en)\/account(?:\/(?:login|register|forgot-password|reset-password|verify-email|orders|profile|data|deleted))?$/,
    /^\/(?:uk|en)\/payment\/(?:return|handoff)$/,
    /^\/store\/(?:config|categories|brands|products|search(?:\/suggest)?|shipping\/options)$/,
    /^\/store\/cart(?:\/items|\/acknowledge)?$/,
    /^\/store\/checkout(?:\/payment-methods)?$/,
    /^\/store\/account\/(?:me|register|login|logout|delete|password-reset(?:\/confirm)?|verify-email(?:\/resend)?|orders)$/,
    /^\/store\/orders\/(?:lookup|cancel|payments(?:\/(?:status|handoff))?)$/,
    /^\/_next\/image$/,
  ];
  let pathname = "/[redacted]";
  if (staticRoutes.some((pattern) => pattern.test(url.pathname))) pathname = url.pathname;
  else {
    const dynamicRoutes: readonly [RegExp, string][] = [
      [/^(\/(?:uk|en)\/(?:p|c|order))\/[^/]+$/, "$1/[redacted]"],
      [/^(\/(?:uk|en)\/account\/orders)\/[^/]+$/, "$1/[redacted]"],
      [/^(\/store\/(?:products|cart\/items))\/[^/]+$/, "$1/[redacted]"],
      [
        /^(\/store\/account\/orders)\/[^/]+(?:\/(cancel|payments)(?:\/[^/]+)?)?$/,
        "$1/[redacted]/$2",
      ],
      [/^(\/store\/shipping\/providers)\/[^/]+\/(cities|pickup-points)$/, "$1/[redacted]/$2"],
      [/^(\/(?:_next\/static|media|admin|admin-ui|webhooks))(?:\/.*)?$/, "$1/[redacted]"],
    ];
    for (const [pattern, replacement] of dynamicRoutes) {
      if (pattern.test(url.pathname)) {
        pathname = url.pathname.replace(pattern, replacement).replace(/\/$/, "");
        break;
      }
    }
  }
  return `${verb} ${origin} ${pathname}`;
}

export function isPrivatePath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return (
    path.startsWith("/admin") ||
    path.includes("/reset-password") ||
    path.includes("/verify-email") ||
    /^\/store\/account\/password-reset\/confirm(?:\/|$)/.test(path)
  );
}

/** Includes invoice creation, status reads (which can contact providers), and signed handoffs. */
export function isPaymentPath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return (
    /(?:^|\/)invoices?(?:\/|$)/.test(path) ||
    /^\/store\/orders\/payments(?:\/|$)/.test(path) ||
    /^\/store\/account\/orders\/[^/]+\/payments(?:\/|$)/.test(path) ||
    /\/payments?\/(?:handoff|return)(?:\/|$)/.test(path) ||
    /^\/webhooks(?:\/|$)/.test(path)
  );
}
