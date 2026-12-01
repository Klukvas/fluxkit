import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadStorefrontEnv } from "@fluxkit/config";
import type { NextConfig } from "next";
import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_BUILD,
  PHASE_PRODUCTION_SERVER,
} from "next/constants.js";

// Keep in sync with defaultLocale in @fluxkit/ui (this file runs in plain Node and cannot import the bundler-built package).
const DEFAULT_LOCALE = "uk";

/**
 * Reads the repository's root `.env` (the file the API reads, README quick start) for `next dev` and `next start`, so one
 * file configures both apps. Variables already set in the shell win, as with `node --env-file`. A missing file is normal
 * (production sets real variables); a malformed variable still fails in `loadStorefrontEnv`. `next build` never reads it,
 * so a build does not depend on runtime settings. It is not done with `node --env-file`: Next copies the flags of the
 * Node process into `NODE_OPTIONS` of its workers, and Node refuses `--env-file` there.
 */
export function loadRootEnvFile(phase: string, file = resolve(process.cwd(), "../../.env")): void {
  if (phase !== PHASE_DEVELOPMENT_SERVER && phase !== PHASE_PRODUCTION_SERVER) return;
  if (existsSync(file)) process.loadEnvFile(file);
}

/**
 * The marker every placeholder legal text carries (`src/config/legal.ts` `LEGAL_PLACEHOLDER_MARKER`; a spec keeps the two
 * equal: this file runs in plain Node and cannot import the app's source).
 */
export const LEGAL_MARKER = "TODO(fluxkit): replace with the shop's own legal text";

/**
 * The release check of a client fork (privacy plan step 10, owner answer 10): with `STOREFRONT_REQUIRE_LEGAL_TEXT=true` a
 * production build REFUSES while ANY legal placeholder remains: a `legal.*` message of any language that still carries the
 * placeholder marker (a backstop for older fork texts;
 * read from the MERGED messages, the area files plus the fork's extras and overrides, `readMergedMessages`), or
 * a controller identity value (`src/config/legal-identity.json`) that is missing, `null`, empty or blank, or (repair batch 2)
 * an entry of `src/config/demo-content.json` that still marks a shop page, the contacts, the home texts or the trust bar as the
 * template's demo copy, or a legal page awaiting lawyer review (`legalTexts`). Each offender is named. A legal marker is not shown on the page
 * (`withoutLegalMarker` in `src/config/legal.ts`). Master builds without the variable (it ships default texts awaiting legal review), so its CI and e2e builds are unaffected. Fails closed:
 * when asked to check and the messages or the identity file cannot be read, the build stops.
 */
export const LEGAL_IDENTITY_FIELDS = [
  "shopLegalName",
  "shopTaxId",
  "shopEmail",
  "shopPhone",
  "shopLegalAddress",
  "privacyContact",
  "lastUpdated",
] as const;

/**
 * The entries of `src/config/demo-content.json` (repair batch 2, plan docs/plans/2026-11-06-storefront-shop-pages.md; the app's
 * typed copy is `src/config/demo-content.ts`, a spec keeps the two equal): the shop pages whose texts are still the template's
 * (a list of slugs), legal texts awaiting review, and three flags for the contacts, the home texts and the trust bar.
 */
export const LEGAL_TEXT_SLUGS = ["privacy", "terms", "cookies"] as const;

export const DEMO_CONTENT_FLAGS = ["contacts", "home", "trustBar"] as const;

/**
 * What of `demo-content.json` is still demo copy, one line per entry (`shopPages: faq`, `contacts`). Fails closed: a missing or
 * malformed file, an unknown key or a value of the wrong type throws, so a typo cannot switch the check off.
 */
export function demoContentLeft(file: string): string[] {
  if (!existsSync(file)) {
    throw new Error(
      `STOREFRONT_REQUIRE_LEGAL_TEXT is set but the demo content file was not found (${file}).`,
    );
  }
  let content: unknown;
  try {
    content = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    throw new Error(`${file} must hold an object.`);
  }
  const entries = content as Record<string, unknown>;
  const known = new Set<string>(["shopPages", "legalTexts", ...DEMO_CONTENT_FLAGS]);
  const unknown = Object.keys(entries).filter((key) => !known.has(key));
  if (unknown.length > 0) throw new Error(`${file} has unknown keys: ${unknown.join(", ")}.`);
  const pages = entries["shopPages"] ?? [];
  if (!Array.isArray(pages) || pages.some((slug) => typeof slug !== "string")) {
    throw new Error(`${file}: "shopPages" must be a list of page slugs.`);
  }
  const left = (pages as string[]).map((slug) => `shopPages: ${slug}`);
  // Required, unlike the older entries: a fork merging this change must state the review status (`[]` once a lawyer
  // reviewed every page), so a missing key cannot pass the check while the pages show the template's default texts.
  const legal = entries["legalTexts"];
  if (legal === undefined) {
    throw new Error(
      `${file}: "legalTexts" is missing: list the legal pages still awaiting legal review, or [] once all were reviewed.`,
    );
  }
  if (!Array.isArray(legal) || legal.some((slug) => typeof slug !== "string")) {
    throw new Error(`${file}: "legalTexts" must be a list of legal page slugs.`);
  }
  const unknownLegal = (legal as string[]).filter(
    (slug) => !LEGAL_TEXT_SLUGS.some((knownSlug) => knownSlug === slug),
  );
  if (unknownLegal.length > 0) {
    throw new Error(`${file}: "legalTexts" has unknown slugs: ${unknownLegal.join(", ")}.`);
  }
  left.push(...(legal as string[]).map((slug) => `legalTexts: ${slug}`));
  for (const flag of DEMO_CONTENT_FLAGS) {
    const value = entries[flag] ?? false;
    if (typeof value !== "boolean") throw new Error(`${file}: "${flag}" must be true or false.`);
    if (value) left.push(flag);
  }
  return left;
}

function readJsonObject(file: string): Record<string, unknown> {
  let content: unknown;
  try {
    content = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    throw new Error(`${file} must hold an object.`);
  }
  return content as Record<string, unknown>;
}

/**
 * The reserved namespace of a fork's own keys in `src/messages-extra` (`CUSTOM_NAMESPACE` in `src/messages/areas.ts`; a spec
 * keeps the two equal: this file runs in plain Node and cannot import the app's source).
 */
export const CUSTOM_MESSAGE_NAMESPACE = "custom";

/**
 * The namespace of the feature slices' texts (`FEATURES_NAMESPACE` in `src/features/registry.ts`; a spec keeps the two equal).
 */
export const FEATURES_MESSAGE_NAMESPACE = "features";

/**
 * The message files of the feature slices for one locale: `<appDir>/[locale]/(feature-<name>)/_feature/messages/<locale>.json`
 * of every slice on disk, in name order (the generated registry's order, `scripts/generate-feature-registry.mjs`). A slice
 * without the file of a locale, or a `(feature-...)` folder whose name is not a feature name, throws.
 */
export function featureMessageFiles(
  appDir: string,
  locale: string,
): { name: string; file: string }[] {
  const localeDir = resolve(appDir, "[locale]");
  if (!existsSync(localeDir)) throw new Error(`${localeDir} was not found.`);
  return readdirSync(localeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("(feature-"))
    .map((entry) => entry.name)
    .sort()
    .map((group) => {
      const name = /^\(feature-([a-z][a-z0-9-]*)\)$/.exec(group)?.[1];
      if (name === undefined)
        throw new Error(`${resolve(localeDir, group)} is not a feature slice name.`);
      const file = resolve(localeDir, group, "_feature", "messages", `${locale}.json`);
      if (!existsSync(file)) throw new Error(`The feature messages file ${file} was not found.`);
      return { name, file };
    });
}

/**
 * One merged message: its text and the file it came from (`messages/en/legal.json`, `messages-extra/en.json`,
 * `messages-overrides/en.json`).
 */
export interface MergedMessage {
  value: unknown;
  file: string;
}

/**
 * The messages the app renders, per locale, read in plain Node (this file cannot import `src/messages/index.ts`; a spec
 * keeps the two equal): every area file `<messagesDir>/<locale>/<area>.json`, then the texts of the feature slices under
 * `<appDir>` (`features.<name>.` only, plan docs/plans/2026-11-13-blog.md, E6), then the fork's own `custom.` keys from
 * `<extrasDir>/<locale>.json`, then `<overridesDir>/<locale>.json` merged last (plan
 * docs/plans/2026-11-08-design-changeability.md, WP3; extras: owner decision 2026-11-09). Fails closed, so the release check
 * can never pass by reading nothing: no locale folder or an empty one, a flat `*.json` left at the top of `messagesDir` (the
 * pre-split layout; the app would ignore it), a key in two area files, a feature message outside its namespace, already
 * present or empty, a missing extras or overrides file, an extra key
 * outside `custom.` or one the base already has, an override key without a base message and an extra or override value that
 * is not a non-empty string all throw.
 */
export function readMergedMessages(
  messagesDir: string,
  extrasDir: string,
  overridesDir: string,
  appDir: string,
): Record<string, Record<string, MergedMessage>> {
  const flat = readdirSync(messagesDir).filter((name) => name.endsWith(".json"));
  if (flat.length > 0) {
    throw new Error(
      `${messagesDir} holds ${flat.join(", ")}: a flat message file of the old layout, which the app no longer reads. ` +
        "Move its texts into src/messages-overrides/<locale>.json (docs/migrations/2026-11-08-storefront-messages-split.md).",
    );
  }
  const locales = readdirSync(messagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (locales.length === 0) throw new Error(`${messagesDir} holds no message files.`);
  const result: Record<string, Record<string, MergedMessage>> = {};
  for (const locale of locales) {
    const files = readdirSync(resolve(messagesDir, locale))
      .filter((name) => name.endsWith(".json"))
      .sort();
    if (files.length === 0) throw new Error(`${messagesDir}/${locale} holds no message files.`);
    const merged: Record<string, MergedMessage> = {};
    for (const name of files) {
      const file = `messages/${locale}/${name}`;
      for (const [key, value] of Object.entries(
        readJsonObject(resolve(messagesDir, locale, name)),
      )) {
        const known = merged[key];
        if (known !== undefined) {
          throw new Error(`Message key "${key}" is defined in both ${known.file} and ${file}.`);
        }
        merged[key] = { value, file };
      }
    }
    // Same rules and messages as `applyFeatureMessages` in src/messages/index.ts: the app would refuse these at load.
    for (const { name, file } of featureMessageFiles(appDir, locale)) {
      const prefix = `${FEATURES_MESSAGE_NAMESPACE}.${name}.`;
      const shown = `app/[locale]/(feature-${name})/_feature/messages/${locale}.json`;
      for (const [key, value] of Object.entries(readJsonObject(file))) {
        if (!key.startsWith(prefix) || key.length === prefix.length) {
          throw new Error(
            `Feature message "${key}" in ${shown} is outside the feature's namespace "${prefix}".`,
          );
        }
        if (merged[key] !== undefined) {
          throw new Error(`Feature message "${key}" in ${shown} already has a message.`);
        }
        if (typeof value !== "string" || value.trim() === "") {
          throw new Error(`Feature message "${key}" in ${shown} must be a non-empty string.`);
        }
        merged[key] = { value, file: shown };
      }
    }
    // Same rules and messages as `applyExtras` in src/messages/index.ts: the app would refuse these extras at load.
    const extrasFile = resolve(extrasDir, `${locale}.json`);
    if (!existsSync(extrasFile)) {
      throw new Error(`The message extras file ${extrasFile} was not found.`);
    }
    const customPrefix = `${CUSTOM_MESSAGE_NAMESPACE}.`;
    for (const [key, value] of Object.entries(readJsonObject(extrasFile))) {
      if (!key.startsWith(customPrefix) || key.length === customPrefix.length) {
        throw new Error(
          `Message extra "${key}" in ${extrasFile} is outside the reserved namespace "${customPrefix}" (a fork's own keys are "${customPrefix}<name>"; to change an upstream text use src/messages-overrides).`,
        );
      }
      const known = merged[key];
      if (known !== undefined) {
        throw new Error(
          `Message extra "${key}" in ${extrasFile} already has a base message in ${known.file} (extras add keys; to replace a text use src/messages-overrides).`,
        );
      }
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`Message extra "${key}" in ${extrasFile} must be a non-empty string.`);
      }
      merged[key] = { value, file: `messages-extra/${locale}.json` };
    }
    const overridesFile = resolve(overridesDir, `${locale}.json`);
    if (!existsSync(overridesFile)) {
      throw new Error(`The message overrides file ${overridesFile} was not found.`);
    }
    for (const [key, value] of Object.entries(readJsonObject(overridesFile))) {
      if (merged[key] === undefined) {
        throw new Error(
          `Message override "${key}" in ${overridesFile} has no base message (a typo, or a key upstream renamed or removed).`,
        );
      }
      // Same rule and message as `applyOverrides` in src/messages/index.ts: the app would refuse this value at load.
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(
          `Message override "${key}" in ${overridesFile} must be a non-empty string.`,
        );
      }
      merged[key] = { value, file: `messages-overrides/${locale}.json` };
    }
    result[locale] = merged;
  }
  return result;
}

export function assertNoLegalPlaceholders(options: {
  enabled: boolean;
  /** `src/messages`: the area files `<locale>/<area>.json`. */
  messagesDir: string;
  /** `src/messages-extra`: a fork's own `custom.` keys, `<locale>.json`, merged after the area files. */
  extrasDir: string;
  /** `src/messages-overrides`: a fork's `<locale>.json`, merged last. */
  overridesDir: string;
  /** `src/app`: the feature slices' texts, `[locale]/(feature-<name>)/_feature/messages/<locale>.json`, merged after the area files. */
  appDir: string;
  identityFile: string;
  /** `src/config/demo-content.json`: the shop pages, contacts, home texts and trust bar that are still demo copy. */
  demoContentFile: string;
}): void {
  if (!options.enabled) return;
  if (!existsSync(options.messagesDir)) {
    throw new Error(
      `STOREFRONT_REQUIRE_LEGAL_TEXT is set but the messages directory was not found (${options.messagesDir}).`,
    );
  }
  if (!existsSync(options.identityFile)) {
    throw new Error(
      `STOREFRONT_REQUIRE_LEGAL_TEXT is set but the legal identity file was not found (${options.identityFile}).`,
    );
  }
  const found: string[] = [];
  for (const messages of Object.values(
    readMergedMessages(
      options.messagesDir,
      options.extrasDir,
      options.overridesDir,
      options.appDir,
    ),
  )) {
    for (const [key, { value, file }] of Object.entries(messages)) {
      if (key.startsWith("legal.") && typeof value === "string" && value.includes(LEGAL_MARKER)) {
        found.push(`${file}: ${key}`);
      }
    }
  }
  const identity = JSON.parse(readFileSync(options.identityFile, "utf8")) as Record<
    string,
    unknown
  >;
  const unset = LEGAL_IDENTITY_FIELDS.filter((field) => {
    const value = identity[field];
    return typeof value !== "string" || value.trim() === "";
  });
  const demo = demoContentLeft(options.demoContentFile);
  const problems: string[] = [];
  if (found.length > 0) {
    problems.push(`these messages still carry the placeholder marker:\n${found.join("\n")}`);
  }
  if (unset.length > 0) {
    problems.push(
      `these legal identity values in ${options.identityFile} are still unset or empty:\n${unset.join("\n")}`,
    );
  }
  if (demo.length > 0) {
    problems.push(
      `these parts are still the template's demo copy (replace them, then remove them from ${options.demoContentFile}):\n${demo.join("\n")}`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      "A production build with STOREFRONT_REQUIRE_LEGAL_TEXT=true needs the shop's own legal texts, identity, shop pages and contacts, but " +
        problems.join("\n"),
    );
  }
}

/**
 * `phase` is the Next.js phase, not NODE_ENV: it is `phase-development-server` only for `next dev`.
 *
 * The `/store/*` rewrite exists for local development only (ADR 0026). In every deployed environment an edge reverse
 * proxy routes `/store/*` to the API and sets `X-Forwarded-For` itself; a Next rewrite would leave the API without the
 * real client address (docs/plans/2026-10-18-storefront.md, "Runtime test of the dev rewrite"), so it is never emitted
 * for a production build or server.
 */
export default function config(phase: string): NextConfig {
  loadRootEnvFile(phase);
  if (phase === PHASE_PRODUCTION_BUILD) {
    assertNoLegalPlaceholders({
      enabled: process.env.STOREFRONT_REQUIRE_LEGAL_TEXT === "true",
      messagesDir: resolve(process.cwd(), "src/messages"),
      extrasDir: resolve(process.cwd(), "src/messages-extra"),
      overridesDir: resolve(process.cwd(), "src/messages-overrides"),
      appDir: resolve(process.cwd(), "src/app"),
      identityFile: resolve(process.cwd(), "src/config/legal-identity.json"),
      demoContentFile: resolve(process.cwd(), "src/config/demo-content.json"),
    });
  }
  // Read once, here, by `next build` (the CSP headers are stored in the build output, so changing the CSP list needs a
  // rebuild) and again by `next start` (the image optimizer's allow-list). No API_INTERNAL_URL exists at build time; a
  // placeholder satisfies the shared parser, only `imageHosts` is read. A malformed list stops the build or the server
  // here, loudly (README, "Images").
  const { imageHosts } = loadStorefrontEnv({
    API_INTERNAL_URL: "http://127.0.0.1",
    STOREFRONT_IMAGE_HOSTS: process.env.STOREFRONT_IMAGE_HOSTS,
  });
  const development = phase === PHASE_DEVELOPMENT_SERVER;
  return {
    reactStrictMode: true,
    // DEVELOPMENT ONLY (owner decision 2026-11-01, option a of docs/plans/2026-11-01-demo-images-local-run.md): the API's
    // media prefix, inlined for `next dev` so pages render local uploads as `/media/<key>` (rewritten below). Every other
    // phase inlines an EMPTY prefix, so a production bundle (server code included) never reads the variable from its
    // environment, even with NODE_ENV=development forced (review F1 of PR 209); `lib/image-source.ts` also ignores the
    // prefix unless NODE_ENV is development.
    ...(development ? developmentMediaEnv() : { env: { FLUXKIT_DEV_MEDIA_BASE_URL: "" } }),
    // `next start` evaluates this file again, so the optimizer allows the hosts of the variable as the server STARTS; the
    // pages read the same variable (`lib/image-hosts.server.ts`) and so agree with it. The CSP below keeps the build value.
    images: {
      remotePatterns: imageHosts.map((hostname) => ({ protocol: "https" as const, hostname })),
    },
    // Upgrade reminders of `next dev` and `next build` for versions with a published security advisory (the default,
    // written down by `next upgrade --agent=security`); `false` turns them off. It never upgrades anything by itself.
    experimental: {
      agentUpgrade: "security",
    },
    async redirects() {
      return [{ source: "/", destination: `/${DEFAULT_LOCALE}`, permanent: false }];
    },
    async headers() {
      return headerRules({ development: phase === PHASE_DEVELOPMENT_SERVER, imageHosts });
    },
    async rewrites() {
      if (phase !== PHASE_DEVELOPMENT_SERVER) return [];
      // Throws (no fallback) when API_INTERNAL_URL is missing or malformed, so `next dev` stops instead of proxying nowhere.
      const { apiInternalUrl } = loadStorefrontEnv(process.env);
      return [
        { source: "/store/:path*", destination: `${apiInternalUrl}/store/:path*` },
        // Uploaded images of the local API (development only, see `env` above).
        { source: "/media/:path*", destination: `${apiInternalUrl}/media/:path*` },
      ];
    },
  };
}

/**
 * The API's media prefix for `next dev`: `MEDIA_PUBLIC_BASE_URL` (the same root `.env` as the API) or, unset, the API's
 * own development default `API_INTERNAL_URL` + `/media`. A malformed `MEDIA_PUBLIC_BASE_URL` stops the dev server without
 * repeating it. Without a valid `API_INTERNAL_URL` there is no prefix here: the `/store` rewrite stops the dev server
 * with that variable's own error.
 */
function developmentMediaEnv(): { env?: Record<string, string> } {
  const base = developmentMediaBaseUrl();
  return base === undefined ? {} : { env: { FLUXKIT_DEV_MEDIA_BASE_URL: base } };
}

function developmentMediaBaseUrl(): string | undefined {
  const configured = process.env.MEDIA_PUBLIC_BASE_URL;
  if (configured !== undefined && configured !== "") {
    let url: URL | undefined;
    try {
      url = new URL(configured);
    } catch {
      url = undefined;
    }
    if (url === undefined || (url.protocol !== "http:" && url.protocol !== "https:")) {
      throw new Error("MEDIA_PUBLIC_BASE_URL must be an absolute http(s) URL (see .env.example).");
    }
    return configured.replace(/\/+$/, "");
  }
  const internal = process.env.API_INTERNAL_URL;
  if (internal === undefined || internal === "") return undefined;
  const { apiInternalUrl } = loadStorefrontEnv(process.env);
  return `${apiInternalUrl}/media`;
}

/**
 * Security headers of the storefront (plan 2026-10-18-storefront.md, "Security", owner answer 13). This file runs in plain
 * Node from `next.config.ts`, so it imports nothing from the bundler-built workspace packages.
 *
 * The policy has no nonces: nonces would make every page dynamic and uncacheable, so Next's inline bootstrap scripts are
 * allowed with `'unsafe-inline'`. That is acceptable only because the storefront loads no third-party script and renders no
 * HTML from the API; the CSP is the second line behind that rule, not the first.
 */

export interface SecurityHeadersOptions {
  /** `next dev`: adds `'unsafe-eval'` (React's development call stacks) and the hot-reload websocket. */
  development: boolean;
  /** Host names from `STOREFRONT_IMAGE_HOSTS`, already validated by `loadStorefrontEnv`. */
  imageHosts: readonly string[];
}

export interface HeaderEntry {
  key: string;
  value: string;
}

const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export function buildContentSecurityPolicy(options: SecurityHeadersOptions): string {
  for (const host of options.imageHosts) {
    // A defence in depth: a host is spliced into a header, so it must be a bare DNS name.
    if (!HOSTNAME.test(host)) {
      throw new RangeError(
        "An image host must be a bare host name (no scheme, port, path or wildcard).",
      );
    }
  }
  const scriptSources = [
    "'self'",
    "'unsafe-inline'",
    ...(options.development ? ["'unsafe-eval'"] : []),
  ];
  const connectSources = ["'self'", ...(options.development ? ["ws:", "wss:"] : [])];
  const imageSources = ["'self'", "data:", ...options.imageHosts.map((host) => `https://${host}`)];
  const directives: [string, string[]][] = [
    ["default-src", ["'self'"]],
    ["script-src", scriptSources],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", imageSources],
    ["connect-src", connectSources],
    ["frame-ancestors", ["'none'"]],
    ["base-uri", ["'self'"]],
    // ADR 0059: LiqPay checkout is a browser form POST. Always allow this one host so enabling
    // `liqpay` needs no rebuild (documented trade-off in docs/contracts/config.md).
    ["form-action", ["'self'", "https://www.liqpay.ua"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}

/**
 * The pages that show a guest order's access token (it lives in their URL fragment): `/{locale}/order/{number}`. They send
 * no `Referer` at all. A fragment is never part of a `Referer` anyway; this also hides the order number and keeps the rule
 * strict should a later change ever put something secret into the path.
 */
export const TOKEN_PAGE_SOURCE = "/:locale/order/:path*";

/**
 * The payment return page (ADR 0032 decision 6): the provider sends the shopper back to `/{locale}/payment/return?payment=<id>`.
 * The id is an attempt reference, not a secret, but the page belongs to one order, so it sends no `Referer` either.
 */
export const PAYMENT_RETURN_PAGE_SOURCE = "/:locale/payment/return";

/**
 * The LiqPay (and other form-handoff) bridge page (ADR 0059): `/{locale}/payment/handoff?payment=<id>`.
 * It auto-POSTs signed fields to the provider; send no Referer so the signature does not leak to analytics.
 */
export const PAYMENT_HANDOFF_PAGE_SOURCE = "/:locale/payment/handoff";

/**
 * The three pages of the emailed links (email plan step 10): forgot password, reset password and verify email. The last two
 * read a bearer token from their URL fragment; all three send no `Referer`, so nothing about the visit (the address, that
 * a reset was asked for) reaches another site.
 */
export const ACCOUNT_EMAIL_PAGE_SOURCE =
  "/:locale/account/:page(forgot-password|reset-password|verify-email)";

/**
 * Every header rule, in order. Next applies all rules that match a path and the LAST one wins for a repeated key, so the
 * `no-referrer` rules (the order page, the emailed-link pages) come after the site-wide policy.
 */
export function headerRules(
  options: SecurityHeadersOptions,
): { source: string; headers: HeaderEntry[] }[] {
  return [
    { source: "/:path*", headers: securityHeaders(options) },
    { source: TOKEN_PAGE_SOURCE, headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    {
      source: ACCOUNT_EMAIL_PAGE_SOURCE,
      headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
    },
    {
      source: PAYMENT_RETURN_PAGE_SOURCE,
      headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
    },
    {
      source: PAYMENT_HANDOFF_PAGE_SOURCE,
      headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
    },
  ];
}

export function securityHeaders(options: SecurityHeadersOptions): HeaderEntry[] {
  return [
    { key: "Content-Security-Policy", value: buildContentSecurityPolicy(options) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // The guest order page, the payment return page and the emailed-link pages override this with `no-referrer` (their URL fragments never leave the
    // browser, but be strict).
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    // Only where HTTPS is certain: a browser would otherwise pin http://localhost for a year. Browsers ignore it over HTTP.
    ...(options.development
      ? []
      : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
  ];
}
