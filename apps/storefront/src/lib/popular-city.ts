import type { ShippingCity } from "@fluxkit/api-client";
import type { PopularCitiesConfig } from "../config/checkout";

export const CITY_KIND_PREFIXES: Readonly<Record<string, string>> = { uk: "місто", en: "city" };

function normalizeText(text: string): string {
  return text.normalize("NFC").replace(/[’ʼ`]/g, "'").replace(/\s+/gu, " ").trim();
}

export function matchPopularCity(
  cities: readonly ShippingCity[],
  label: string,
  locale: string,
  nameFormat: PopularCitiesConfig["nameFormat"],
): ShippingCity | null {
  const prefix = nameFormat === "cityKindPrefix" ? CITY_KIND_PREFIXES[locale] : undefined;
  if (
    nameFormat === "cityKindPrefix" &&
    (prefix === undefined || !Object.hasOwn(CITY_KIND_PREFIXES, locale))
  ) {
    return null;
  }
  const normalizedLabel = normalizeText(label).toLocaleLowerCase(locale);
  if (normalizedLabel === "") return null;
  const expectedName = prefix === undefined ? normalizedLabel : `${prefix} ${normalizedLabel}`;
  let match: ShippingCity | null = null;
  for (const city of cities) {
    if (city.region?.includes(",") === true) continue;
    if (nameFormat === "plain" && city.region === null) continue;
    if (normalizeText(city.name).toLocaleLowerCase(locale) !== expectedName) continue;
    if (match !== null) return null;
    match = city;
  }
  return match;
}
