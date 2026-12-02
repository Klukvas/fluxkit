import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { messagesForArea } from "../../test-helpers";
import { COUPON_SCOPES, COUPON_TYPES, COUPON_USE_STATES } from "./coupon-api";
import { STATE_TONES } from "./coupon-display";
import { COUPON_REASONS, COUPON_RULES } from "./coupon-save";
import { MESSAGE_FILES } from "./pages";
import en from "./messages/en.json";
import uk from "./messages/uk.json";

const files = { uk: uk as Record<string, string>, en: en as Record<string, string> };
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the coupons' messages", () => {
  it("have the same keys and placeholders in uk and en, all under features.coupons.", () => {
    expect(Object.keys(files.uk).sort()).toEqual(Object.keys(files.en).sort());
    for (const [key, text] of Object.entries(files.en)) {
      expect(key.startsWith("features.coupons."), key).toBe(true);
      expect(placeholders(files.uk[key] ?? ""), key).toEqual(placeholders(text));
      expect((files.uk[key] ?? "").trim(), key).not.toBe("");
    }
  });

  it("cover every key the slice's source uses, with the files its screens load", async () => {
    const visible = {
      uk: await messagesForArea("uk", MESSAGE_FILES),
      en: await messagesForArea("en", MESSAGE_FILES),
    };
    const sources = readdirSync(import.meta.dirname).filter(
      (name) => /\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name) && name !== "test-fixtures.ts",
    );
    const literal =
      /["'`]((?:features|dict|errors|status|action|page|nav|order)\.[A-Za-z0-9_.]*[A-Za-z0-9_])["'`]/g;
    let used = 0;
    for (const name of sources) {
      const text = readFileSync(join(import.meta.dirname, name), "utf8");
      for (const match of text.matchAll(literal)) {
        const key = match[1] as string;
        used += 1;
        for (const locale of ["uk", "en"] as const) {
          expect(key in visible[locale], `${name} uses "${key}" (${locale})`).toBe(true);
        }
      }
    }
    expect(used).toBeGreaterThan(100);
  });

  it("have the keys the source builds from a value", () => {
    const built = [
      ...COUPON_TYPES.map((type) => `features.coupons.type.${type}`),
      ...COUPON_SCOPES.map((scope) => `features.coupons.scope.${scope}`),
      ...Object.keys(STATE_TONES).flatMap((state) => [
        `features.coupons.state.${state}`,
        `features.coupons.status.is.${state}`,
      ]),
      ...COUPON_USE_STATES.map((state) => `features.coupons.useState.${state}`),
      ...COUPON_REASONS.map((reason) => `features.coupons.reason.${reason}`),
      ...COUPON_RULES.map((rule) => `features.coupons.reason.${rule}`),
      ...["empty", "comma_separator", "invalid_format", "too_many_decimals", "out_of_range"].map(
        (reason) => `features.coupons.percent.${reason}`,
      ),
      ...[
        "empty",
        "comma_separator",
        "inner_space",
        "negative_amount",
        "invalid_format",
        "too_many_decimals",
        "negative_zero",
        "amount_out_of_range",
      ].map((reason) => `features.coupons.money.${reason}`),
      ...["category", "product", "variant"].flatMap((scope) => [
        `features.coupons.targets.heading.${scope}`,
        `features.coupons.targets.hint.${scope}`,
      ]),
      ...["gap", "ambiguous"].map((note) => `features.coupons.dates.note.${note}`),
      ...["startsAt", "endsAt"].map((field) => `features.coupons.dates.${field}`),
      ...["totalLimit", "perCustomerLimit"].flatMap((field) => [
        `features.coupons.limits.${field}`,
        `features.coupons.limits.${field}Hint`,
      ]),
      ...["activated", "deactivated"].map((kind) => `features.coupons.status.done.${kind}`),
      ...["required", "invalid_day", "end_before_start", "out_of_range", "too_long"].map(
        (reason) => `features.coupons.report.period.${reason}`,
      ),
      ...["placements", "uses", "held", "released", "paid", "grantedSavings", "paidSavings"].map(
        (field) => `features.coupons.report.${field}`,
      ),
      ...["fromDay", "toDay"].map((field) => `features.coupons.report.${field}`),
    ];
    for (const key of built) {
      expect(key in files.en, key).toBe(true);
      expect(key in files.uk, key).toBe(true);
    }
  });
});
