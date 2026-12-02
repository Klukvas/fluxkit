import { createTranslator } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { describeOrderAreaFieldError } from "../areas/orders/order-reasons";
import { describeFieldError } from "../lib/problem-messages";
import { withLazyReasonFallback } from "./lazy-reason-fallback";

const eager = {
  "errors.generic": "Something went wrong",
  "errors.reference": "Code: {code}",
  "errors.reason.required": "Required",
};

describe("withLazyReasonFallback", () => {
  it("answers the generic message and the reason code (errors.reference) for a lazy-area reason whose file is not loaded", () => {
    const t = withLazyReasonFallback(createTranslator(eager, "en"), eager);
    expect(t("errors.reason.cod_waybill_pending")).toBe(
      "Something went wrong Code: cod_waybill_pending",
    );
    expect(t("errors.reason.carrier_no_cod")).toBe("Something went wrong Code: carrier_no_cod");
    for (const code of ["cod_manual_waybill", "not_cod_manual"]) {
      const descriptor = describeOrderAreaFieldError(code);
      expect(t(descriptor.key)).toBe(`Something went wrong Code: ${code}`);
    }
    expect(t("errors.reason.required")).toBe("Required");
  });

  it("shows the same texts as the unknown-code path: its message, then errors.reference with the code", () => {
    const t = withLazyReasonFallback(createTranslator(eager, "en"), eager);
    const unknown = describeFieldError("claim_too_recent_v2");
    expect(unknown).toEqual({ key: "errors.generic", code: "claim_too_recent_v2" });
    const shownForUnknown = `${t(unknown.key)} ${t("errors.reference", { code: unknown.code as string })}`;
    expect(t("errors.reason.claim_too_recent_v2")).toBe(shownForUnknown);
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
