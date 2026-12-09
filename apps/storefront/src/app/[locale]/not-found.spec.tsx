import { describe, expect, it, vi } from "vitest";
import { NotFoundView } from "../../components/status-views";
import { sentinelTranslator } from "../../components/test-helpers";
import LocaleNotFound from "./not-found";

const { i18n } = vi.hoisted(() => ({ i18n: { locale: "uk" } }));
vi.mock("../../components/i18n-provider", () => ({
  useI18n: () => ({ locale: i18n.locale, t: sentinelTranslator(), messages: {} }),
}));

describe("the not-found page below the locale layout", () => {
  it.each(["uk", "en"])("offers home and the catalog of the %s storefront", (locale) => {
    i18n.locale = locale;
    const element = LocaleNotFound();
    expect(element.type).toBe(NotFoundView);
    expect(element.props).toMatchObject({
      homeHref: `/${locale}`,
      catalogHref: `/${locale}/catalog`,
    });
  });
});
