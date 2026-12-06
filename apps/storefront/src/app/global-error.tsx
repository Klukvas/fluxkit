"use client";

import { createTranslator, defaultLocale, isLocale } from "@fluxkit/ui";
import { usePathname } from "next/navigation";
import { ErrorView } from "../components/status-views";
import { fonts } from "../config/fonts";
import { themeConfig } from "../config/theme";
import { fontVariableClasses } from "../lib/font-classes";
import { localizedHref } from "../lib/locale-path";
import { templateFonts } from "../lib/template-fonts";
import enOverrides from "../messages-overrides/en.json";
import ukOverrides from "../messages-overrides/uk.json";
import en from "../messages/en/shell.json";
import uk from "../messages/uk/shell.json";
import "./globals.css";

const shellMessages = { en, uk };
const overrides = { en: enOverrides, uk: ukOverrides };
const fontClasses = fontVariableClasses([...templateFonts, ...fonts]);
/**
 * Replaces the root layout, so neither its providers nor its styles can be assumed to be present. The theme is the configured
 * default (with `system` following the OS): reading the saved preference here would add a second cookie reader, which the
 * cookie guards (`security-headers.spec.ts`, `source-guards.spec.ts`) deliberately forbid.
 */
export default function GlobalError({
  error,
  reset,
  retry,
}: {
  error: unknown;
  reset: () => void;
  retry?: () => void;
}) {
  const segment = usePathname()?.split("/")[1];
  const locale = segment !== undefined && isLocale(segment) ? segment : defaultLocale;
  // Keep the fallback independent of the full registry and its validation, which can itself fail.
  const errorOverrides = Object.fromEntries(
    Object.entries(overrides[locale]).filter(
      ([key, value]) =>
        key.startsWith("error.") && typeof value === "string" && value.trim() !== "",
    ),
  );
  const t = createTranslator({ ...shellMessages[locale], ...errorOverrides }, locale);
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  return (
    <html lang={locale} data-theme={themeConfig.defaultMode} className={fontClasses}>
      <body className="min-h-screen bg-background text-foreground">
        <title>{t("error.title")}</title>
        <main>
          <ErrorView
            t={t}
            digest={digest}
            homeHref={localizedHref(locale, "/")}
            // Next's retry re-fetches the failed server layout, then resets the boundary.
            onRetry={retry ?? reset}
            reloadHome
          />
        </main>
      </body>
    </html>
  );
}
