import { themeModes } from "@fluxkit/theme";
import { describe, expect, it } from "vitest";
import { themeConfig } from "../config/theme";
import {
  parseThemeChoice,
  resolveThemeMode,
  safeThemeReturnPath,
  THEME_COOKIE,
  themeChoices,
  themeCookie,
} from "./theme-mode";

describe("theme mode", () => {
  it("offers the modes of @fluxkit/theme except `system`, which is no choice", () => {
    expect([...themeChoices]).toEqual(themeModes.filter((mode) => mode !== "system"));
  });

  it("parses light and dark and nothing else, `system` included", () => {
    expect(parseThemeChoice("light")).toBe("light");
    expect(parseThemeChoice("dark")).toBe("dark");
    for (const value of ["system", "", "Dark", "dark ", "auto", "<script>", undefined, null]) {
      expect(parseThemeChoice(value), String(value)).toBeNull();
    }
  });

  it("uses the stored choice while the switch is shown, else the configured default", () => {
    const shown = { defaultMode: "system", showToggle: true } as const;
    expect(resolveThemeMode("dark", shown)).toBe("dark");
    expect(resolveThemeMode("light", shown)).toBe("light");
    expect(resolveThemeMode(undefined, shown)).toBe("system");
    expect(resolveThemeMode("purple", shown)).toBe("system");
    // A `system` cookie stored before the toggle (2026-12-03) is no choice: the page follows the device as on a first visit.
    expect(resolveThemeMode("system", shown)).toBe("system");
    expect(resolveThemeMode("system", { defaultMode: "dark", showToggle: true })).toBe("dark");
    const hidden = { defaultMode: "light", showToggle: false } as const;
    expect(resolveThemeMode("dark", hidden)).toBe("light");
  });

  it("follows the device on a first visit with the toggle shown (owner's decision 2026-12-03)", () => {
    expect(themeConfig).toEqual({ defaultMode: "system", showToggle: true });
  });

  it("writes a first-party preference cookie for the whole site, a year long, Secure on https", () => {
    expect(themeCookie("dark", { secure: false })).toBe(
      `${THEME_COOKIE}=dark; Path=/; Max-Age=31536000; SameSite=Lax`,
    );
    expect(themeCookie("light", { secure: true })).toBe(
      `${THEME_COOKIE}=light; Path=/; Max-Age=31536000; SameSite=Lax; Secure`,
    );
    expect(THEME_COOKIE).toBe("fluxkit_theme");
  });
});

describe("safeThemeReturnPath", () => {
  it("keeps a path of this storefront under a locale", () => {
    for (const path of [
      "/uk",
      "/en",
      "/uk/catalog",
      "/en/p/demo-t-shirt",
      "/uk/c/%D0%BE%D0%B4%D1%8F%D0%B3",
    ]) {
      expect(safeThemeReturnPath(path), path).toBe(path);
    }
  });

  it("sends anything else to the default locale's home page (no open redirect)", () => {
    for (const value of [
      "//evil.example",
      "/uk//evil.example",
      "https://evil.example/uk",
      "/\\evil.example",
      "/uk/%5Cevil",
      "/%2F%2Fevil.example",
      "/de/catalog",
      "/uk/catalog?x=1",
      "/uk/a b",
      "/uk/%E0%A4%A",
      "javascript:alert(1)",
      "",
      "/",
      `/uk/${"a".repeat(1100)}`,
      42,
      undefined,
    ]) {
      expect(safeThemeReturnPath(value), String(value)).toBe("/uk");
    }
  });
});
