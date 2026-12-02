import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { messagePlaceholders } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { LEGAL_PLACEHOLDER_MARKER, withoutLegalMarker } from "../config/legal";
import { FEATURE_CONTROL_MOUNTS } from "../features/control-mounts";
import { SLOT_NAMES } from "../lib/slots";
import { messagesByLocale } from "./index";

// Every check runs on the MERGED messages the app renders: the area files plus the fork's overrides (plan
// 2026-11-08-design-changeability.md, WP3), so an override that breaks parity, a plural group or a placeholder fails here.
const { uk, en } = messagesByLocale;
const files = { uk, en } as const;
const pluralForms = { uk: ["one", "few", "many", "other"], en: ["one", "other"] } as const;
const allCategories = ["zero", "one", "two", "few", "many", "other"];

function pluralGroupOf(key: string): string | null {
  const suffix = key.slice(key.lastIndexOf(".") + 1);
  return allCategories.includes(suffix) ? key.slice(0, key.lastIndexOf(".")) : null;
}

/** Plural forms differ by locale (uk has few and many), so they are compared by group, through the `other` form. */
function comparable(messages: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, message] of Object.entries(messages)) {
    const group = pluralGroupOf(key);
    if (group === null) result[key] = message;
    else if (key.endsWith(".other")) result[`${group}.*`] = message;
  }
  return result;
}

describe("message files", () => {
  it("have the same keys in uk and en (plural groups compared by group)", () => {
    expect(Object.keys(comparable(uk)).sort()).toEqual(Object.keys(comparable(en)).sort());
  });

  it("have the same {placeholders} for every key", () => {
    const ukComparable = comparable(uk);
    const enComparable = comparable(en);
    for (const [key, message] of Object.entries(ukComparable)) {
      const other = enComparable[key];
      expect(other, `en is missing ${key}`).toBeDefined();
      expect(messagePlaceholders(other as string), `placeholders of ${key}`).toEqual(
        messagePlaceholders(message),
      );
    }
  });

  it("hold non-empty strings without literal braces other than placeholders", () => {
    for (const [locale, messages] of Object.entries(files)) {
      for (const [key, message] of Object.entries(messages)) {
        expect(typeof message, `${locale} ${key}`).toBe("string");
        expect(message.trim(), `${locale} ${key}`).not.toBe("");
        expect(message.replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, ""), `${locale} ${key}`).not.toMatch(
          /[{}]/,
        );
      }
    }
  });

  it("have complete plural forms: uk one/few/many/other, en one/other, each with {count}", () => {
    for (const locale of ["uk", "en"] as const) {
      const keys = Object.keys(files[locale]);
      const groups = new Set(
        keys
          .filter((key) => allCategories.includes(key.slice(key.lastIndexOf(".") + 1)))
          .map((key) => key.slice(0, key.lastIndexOf("."))),
      );
      expect(groups.size, `${locale} has at least one plural group`).toBeGreaterThan(0);
      for (const group of groups) {
        const present = keys
          .filter((key) => key.startsWith(`${group}.`))
          .map((key) => key.slice(group.length + 1))
          .filter((suffix) => allCategories.includes(suffix));
        expect([...present].sort(), `${locale} plural forms of ${group}`).toEqual(
          [...pluralForms[locale]].sort(),
        );
        for (const form of pluralForms[locale]) {
          const message = (files[locale] as Record<string, string>)[`${group}.${form}`] as string;
          expect(messagePlaceholders(message), `${locale} ${group}.${form}`).toContain("count");
        }
      }
    }
  });
});

describe("shopper-visible texts (repair batch 2: the owner's review saw developer notes on the page)", () => {
  it("carry no TODO marker, source path or bracketed placeholder; legacy legal intro markers are stripped", () => {
    for (const [locale, messages] of Object.entries(files)) {
      for (const [key, message] of Object.entries(messages)) {
        const legalIntro = /^legal\.[a-z]+\.intro$/.test(key);
        if (message.includes(LEGAL_PLACEHOLDER_MARKER)) {
          expect(legalIntro, `${locale} ${key}: only an intro can hide the legacy marker`).toBe(
            true,
          );
          expect(message.startsWith(LEGAL_PLACEHOLDER_MARKER), `${locale} ${key}`).toBe(true);
        }
        const text = legalIntro ? withoutLegalMarker(message) : message;
        expect(text, `${locale} ${key}`).not.toMatch(/TODO|FIXME|fluxkit\)/i);
        expect(text, `${locale} ${key}`).not.toMatch(/\bsrc\/|\.tsx?\b|\.json\b/);
        expect(text, `${locale} ${key}`).not.toMatch(/\[[^\]]*\]/);
      }
    }
  });
});

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    // Fork fixtures (`lib/*-fork-fixture.*`) are test data of the fork runs: their `custom.` keys belong to those runs' extras,
    // and a fork's own extras must not make them look like missing keys. The fixture feature slice (`features/fixtures/`) is
    // not registered, so its `features.notebook.` keys are not in the app's messages (its spec checks them against its own).
    return /\.(ts|tsx)$/.test(name) &&
      !/\.spec\.tsx?$/.test(name) &&
      !/-fork-fixture\./.test(name) &&
      !/[\\/]features[\\/]fixtures[\\/]/.test(path)
      ? [path]
      : [];
  });
}

describe("message keys used in the source", () => {
  const sourceRoot = join(import.meta.dirname, "..");
  // `custom` (the fork's namespace, `src/messages-extra`) is always scanned, also while the extras are empty upstream: a
  // `custom.` literal outside the fork fixtures fails here at once, and the fixtures' own keys never count, whatever a fork's
  // extras hold (the fork run `vitest.home-fork.config.ts` repeats this with filled extras).
  const namespaces = [...new Set([...Object.keys(en).map((key) => key.split(".")[0]), "custom"])];
  const literal = new RegExp(
    `["'](((?:${namespaces.join("|")})\\.[A-Za-z0-9_.]*[A-Za-z0-9_]))["']`,
    "g",
  );
  // The UI slot names and the feature control mounts (`features/control-mounts.ts`, `cart.code`) look like keys; they are not.
  const slotNames: ReadonlySet<string> = new Set([...SLOT_NAMES, ...FEATURE_CONTROL_MOUNTS]);

  it("exist in both files (a literal that looks like a key must be a key; plural groups count)", () => {
    const used: [string, string][] = [];
    for (const file of sourceFiles(sourceRoot)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(literal)) {
        // The UI slot names (`lib/slots.ts`; `footer.columns` looks like a key of the `footer` namespace) are not keys.
        if (slotNames.has(match[1] as string)) continue;
        used.push([relative(sourceRoot, file), match[1] as string]);
      }
    }
    expect(used.length).toBeGreaterThan(10);
    for (const [file, key] of used) {
      for (const locale of ["uk", "en"] as const) {
        const messages = files[locale] as Record<string, string>;
        const exists =
          key in messages || pluralForms[locale].every((form) => `${key}.${form}` in messages);
        expect(exists, `${file} uses "${key}", missing in the ${locale} messages`).toBe(true);
      }
    }
  });
});
