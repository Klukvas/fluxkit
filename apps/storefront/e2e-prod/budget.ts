import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { FullConfig } from "@playwright/test";

/** Conservative per-project ceilings include cleanup and incidental discovery on nonempty checkout visits. */
export const desktopBatches: Readonly<
  Record<
    string,
    { file: string; grep?: RegExp; registrations: number; login: number; checkout: number }
  >
> = {
  catalog: { file: "catalog.prod.ts", registrations: 0, login: 0, checkout: 0 },
  "catalog-advanced": { file: "catalog-advanced.prod.ts", registrations: 0, login: 0, checkout: 0 },
  cart: { file: "cart.prod.ts", registrations: 0, login: 0, checkout: 4 },
  demo: { file: "demo.prod.ts", registrations: 0, login: 0, checkout: 0 },
  ...Object.fromEntries(
    ["pages", "navigation", "rendering", "search", "product", "home", "contrast"].map((name) => [
      `public-${name}`,
      {
        file: `public-${name}.prod.ts`,
        registrations: 0,
        login: 0,
        checkout: name === "rendering" ? 4 : 0,
      },
    ]),
  ),
  "account-ui": { file: "account-ui.prod.ts", registrations: 0, login: 2, checkout: 0 },
  "account-profile": { file: "account-profile.prod.ts", registrations: 1, login: 1, checkout: 4 },
  "account-auth": {
    file: "account.prod.ts",
    grep: /@auth/,
    registrations: 1,
    login: 3,
    checkout: 0,
  },
  "account-merge": {
    file: "account.prod.ts",
    grep: /@merge/,
    registrations: 1,
    login: 2,
    checkout: 0,
  },
  "account-email": {
    file: "account.prod.ts",
    grep: /@email/,
    registrations: 0,
    login: 0,
    checkout: 0,
  },
  "checkout-ui": { file: "checkout-ui.prod.ts", registrations: 0, login: 0, checkout: 8 },
  "checkout-shipping": {
    file: "checkout-shipping.prod.ts",
    registrations: 0,
    login: 0,
    checkout: 2,
  },
  "checkout-guest": {
    file: "checkout.prod.ts",
    grep: /@guest/,
    registrations: 0,
    login: 0,
    checkout: 4,
  },
  "checkout-customer": {
    file: "checkout.prod.ts",
    grep: /@customer/,
    registrations: 1,
    login: 1,
    checkout: 4,
  },
};

/** Safari repeats every desktop scenario and quota, without the mobile-only tag filter. */
export const desktopSafariBatches = Object.fromEntries(
  Object.entries(desktopBatches).map(([name, budget]) => [`desktop-safari-${name}`, { ...budget }]),
);

/** Each device reuses one independently budgeted batch, restricted to explicitly tagged scenarios. */
export const mobileAreas = [
  "catalog",
  "catalog-advanced",
  "cart",
  "demo",
  "public-pages",
  "public-navigation",
  "public-rendering",
  "public-search",
  "public-product",
  "public-home",
  "account-ui",
  "account-auth",
  "account-profile",
  "checkout-ui",
  "checkout-shipping",
  "checkout-guest",
  "checkout-customer",
] as const;

export const mobileBatches = Object.fromEntries(
  ["ios", "android"].flatMap((device) =>
    mobileAreas.map((area) => {
      const budget = desktopBatches[area];
      if (!budget) throw new Error("Mobile area has no conservative budget.");
      const grep = budget.grep ? new RegExp(`(?=.*@mobile)(?=.*${budget.grep.source})`) : /@mobile/;
      return [`mobile-${device}-${area}`, { ...budget, grep }];
    }),
  ),
);

export const batches = Object.fromEntries(
  Object.entries({ ...desktopBatches, ...desktopSafariBatches, ...mobileBatches }).map(
    ([name, budget]) => [
      name,
      {
        ...budget,
        orders: /^(?:desktop-safari-|mobile-(?:ios|android)-)?checkout-(?:guest|customer)$/.test(
          name,
        )
          ? 1
          : 0,
      },
    ],
  ),
);

export default function printBudget(config: FullConfig): void {
  const selectors = process.argv.flatMap((argument, index, arguments_) =>
    argument === "--project"
      ? [arguments_[index + 1] ?? ""]
      : argument.startsWith("--project=")
        ? [argument.slice(10)]
        : [],
  );
  if (selectors.length !== 1 || !Object.hasOwn(batches, selectors[0] ?? ""))
    throw new Error(
      "Select exactly one production smoke batch with --project=<name>; see e2e-prod/README.md. No unbudgeted full run is allowed.",
    );
  if (
    config.reporter.length !== 1 ||
    resolve(config.reporter[0]?.[0] ?? "") !== resolve(import.meta.dirname, "reporter.ts")
  )
    throw new Error(
      "Production smoke requires its private-data-safe reporter; do not override --reporter.",
    );
  if (
    config.workers !== 1 ||
    config.projects.some((project) => project.retries !== 0 || project.repeatEach !== 1)
  )
    throw new Error(
      "Production smoke refuses retries, repeats or multiple workers; cleanup and budgets require single attempts.",
    );
  const selected = selectors[0];
  if (
    !selected ||
    process.argv.some((argument) => Object.hasOwn(batches, argument) && argument !== selected)
  )
    throw new Error("Exactly one named project may run per invocation.");
  const runId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"] = runId;
  config.metadata["prodSmokeRunId"] = runId;
  const budget = batches[selected];
  if (!budget) throw new Error("Unknown production smoke budget.");
  process.stdout.write(
    `${selected}: <=${String(budget.registrations)} registration, <=${String(budget.login)} login (includes recovery), <=${String(budget.checkout)} checkout-limit discovery + placement requests; <=${String(budget.orders)} unpaid order; cleanup included.\n`,
  );
  process.stdout.write(
    "Shared IP: registration 10/hour; login 20/10min; checkout 10/10min; reset 5/15min; search 60/min, suggest 120/min; catalog 300/min; cart writes 120/min; shipping options 30/min, lookups 60/min. Unless the relevant shared IP counters were confirmed reset, leave >=60s between read-only projects, >=10min after any nonempty checkout project. Each desktop engine pass uses <=4 registrations; each mobile device uses <=3. Chromium desktop plus Safari desktop plus both mobile devices uses <=14, exceeding one idle-IP hourly window. Split passes across windows or confirm scoped resets; never combine complete passes without accounting for all shared counters. Per-account limits remain independent. Cleanup may need a bounded 429 retry; prior traffic reduces headroom.\n",
  );
}
