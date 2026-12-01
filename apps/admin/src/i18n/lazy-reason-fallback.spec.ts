import { createTranslator } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { withLazyReasonFallback } from "./lazy-reason-fallback";

const eager = { "errors.generic": "Something went wrong", "errors.reason.required": "Required" };

describe("withLazyReasonFallback", () => {
  it("answers the generic message for a lazy-area reason whose file is not loaded", () => {
    const t = withLazyReasonFallback(createTranslator(eager, "en"), eager);
    expect(t("errors.reason.cod_waybill_pending")).toBe("Something went wrong");
    expect(t("errors.reason.carrier_no_cod")).toBe("Something went wrong");
    expect(t("errors.reason.required")).toBe("Required");
  });

  it("uses the lazy message once the orders file is loaded", () => {
    const loaded = { ...eager, "errors.reason.cod_waybill_pending": "The waybill is live" };
    const t = withLazyReasonFallback(createTranslator(loaded, "en"), loaded);
    expect(t("errors.reason.cod_waybill_pending")).toBe("The waybill is live");
  });

  it("still throws for any missing key that is not a reason, so untranslated text stays a bug", () => {
    const t = withLazyReasonFallback(createTranslator(eager, "en"), eager);
    expect(() => t("orders.title")).toThrow(/Missing translation key/);
    expect(() => t("errors.code.not_a_code")).toThrow(/Missing translation key/);
  });

  it("keeps plural forms", () => {
    const messages = { ...eager, "items.one": "{count} item", "items.other": "{count} items" };
    const t = withLazyReasonFallback(createTranslator(messages, "en"), messages);
    expect(t.plural("items", 2)).toBe("2 items");
  });
});
