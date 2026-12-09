import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type SmokeLocale = "uk" | "en";
type Messages = Readonly<Record<string, string>>;

const storefront = resolve(import.meta.dirname, "../..");
const overlay = resolve(storefront, "../../clients/heisenberg-ice/files/apps/storefront/src");

// Archived production traces match these copy updates in cached main 9972b5f12e5b43f4091e9fb0f15e66858de466f8.
// Keep this explicit compatibility layer independent of git at runtime; client overrides still win below.
const productionCopy: Readonly<Record<SmokeLocale, Messages>> = {
  en: {
    "account.register.submit": "Create an account",
    "nav.account.register": "Create an account",
    "cart.checkout": "Go to checkout",
    "checkout.submitting": "Placing the order…",
    "order.totals.shipping": "Delivery",
    "theme.toDark": "Switch to dark theme",
    "theme.toLight": "Switch to light theme",
  },
  uk: {
    "cart.checkout": "Перейти до оформлення",
    "checkout.submitting": "Оформлюємо замовлення…",
    "theme.toDark": "Увімкнути темну тему",
    "theme.toLight": "Увімкнути світлу тему",
  },
};

function readMessages(path: string): Messages {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.values(value).some((entry) => typeof entry !== "string")
  )
    throw new Error(`Invalid smoke-test message dictionary: ${path}`);
  return value as Messages;
}

/** Read the same area dictionaries as the storefront, followed by the deployed client's overrides. */
export function messages(locale: SmokeLocale = "uk"): Messages {
  const area = resolve(storefront, "src/messages", locale);
  const base = Object.assign(
    {},
    ...readdirSync(area)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => readMessages(resolve(area, name))),
  ) as Messages;
  // A client build may remove clients/ after applying the overlay; the applied source remains authoritative there.
  return ["messages-overrides", "messages-extra"].reduce<Messages>(
    (merged, directory) => {
      const source = resolve(storefront, "src", directory, `${locale}.json`);
      const client = resolve(overlay, directory, `${locale}.json`);
      return {
        ...merged,
        ...(existsSync(source) ? readMessages(source) : {}),
        ...(existsSync(client) ? readMessages(client) : {}),
      };
    },
    { ...base, ...productionCopy[locale] },
  );
}

export function message(
  locale: SmokeLocale,
  key: string,
  values: Readonly<Record<string, string | number>> = {},
): string {
  const value = messages(locale)[key];
  if (value === undefined) throw new Error(`Unknown storefront message: ${locale}/${key}`);
  return value.replace(/\{([^}]+)\}/g, (placeholder: string, name: string) =>
    values[name] === undefined ? placeholder : String(values[name]),
  );
}
