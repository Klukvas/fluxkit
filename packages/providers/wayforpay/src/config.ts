export const WAYFORPAY_API_URL = "https://api.wayforpay.com/api";
export const WAYFORPAY_READINESS = "stub_only" as const;
export const WAYFORPAY_VERSION = 1;
export const WAYFORPAY_CURRENCY = "UAH";

export interface WayForPayConfig {
  readonly merchantAccount: string;
  readonly secretKey: string;
}

export class WayForPayConfigError extends Error {
  constructor(name: string) {
    super(
      `${name} must contain 8 to 256 visible ASCII characters without spaces or semicolons (value redacted).`,
    );
    this.name = "WayForPayConfigError";
  }
}

function key(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = env[name] ?? "";
  if (!/^[\x21-\x7e]{8,256}$/.test(value) || value.includes(";"))
    throw new WayForPayConfigError(name);
  return value;
}

export function parseWayForPayEnv(
  env: Readonly<Record<string, string | undefined>>,
): WayForPayConfig {
  return Object.freeze({
    merchantAccount: key(env, "WAYFORPAY_MERCHANT_ACCOUNT"),
    secretKey: key(env, "WAYFORPAY_SECRET_KEY"),
  });
}

export function validateIntegrationSecret(field: string, value: string): string | undefined {
  const name =
    field === "merchant_account"
      ? "WAYFORPAY_MERCHANT_ACCOUNT"
      : field === "secret_key"
        ? "WAYFORPAY_SECRET_KEY"
        : undefined;
  if (name === undefined) return "Unknown secret field.";
  try {
    key({ [name]: value }, name);
    return undefined;
  } catch (error) {
    if (error instanceof WayForPayConfigError) return error.message;
    throw error;
  }
}

export const integrationSetupHelp = Object.freeze({
  uk: "Лише перевірка заглушкою; активацію заблоковано до S1. Обидва ключі потрібні разом.",
  en: "Stub-tested only; live activation blocked pending S1. Both credentials are required together.",
});
