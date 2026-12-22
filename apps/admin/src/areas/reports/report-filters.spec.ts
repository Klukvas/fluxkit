import { describe, expect, it } from "vitest";
import {
  defaultReportFilters,
  presetDates,
  readReportFilters,
  reportRequest,
  selectedPreset,
  writeReportFilters,
} from "./report-filters";

const now = new Date("2026-03-31T21:15:00Z");
const config = {
  shopCurrency: "UAH",
  supportedCurrencies: [
    { code: "USD", exponent: 2 },
    { code: "UAH", exponent: 2 },
  ],
};
const zone = "Europe/Kyiv";
const defaults = readReportFilters(new URLSearchParams(), config, zone, now);

describe("sales report calendar and URL", () => {
  it("defaults to 30 local dates including today in the shop currency", () => {
    expect(defaults).toEqual({
      from: "2026-03-03",
      to: "2026-04-01",
      interval: "day",
      currency: "UAH",
      timeZone: zone,
    });
    expect(presetDates("today", zone, now)).toEqual({ from: "2026-04-01", to: "2026-04-01" });
    expect(presetDates("7", zone, now)).toEqual({ from: "2026-03-26", to: "2026-04-01" });
    expect(presetDates("30", "UTC", now)).toEqual({ from: "2026-03-02", to: "2026-03-31" });
  });

  it("defaults only missing or empty zones and uses UTC for a bare browser zone", () => {
    expect(readReportFilters(new URLSearchParams(), config, "GMT", now)).toMatchObject({
      timeZone: "UTC",
      to: "2026-03-31",
    });
    expect(readReportFilters(new URLSearchParams("timeZone="), config, zone, now)).toEqual(
      defaults,
    );
  });

  it("resets a rejected report to browser dates, daily grouping and shop currency", () => {
    const rejected = readReportFilters(
      new URLSearchParams("timeZone=CET&interval=month&currency=USD&from=2025-01-01&to=2025-01-02"),
      config,
      zone,
      now,
    );
    expect(rejected).toMatchObject({ timeZone: "CET", interval: "month", currency: "USD" });
    expect(defaultReportFilters(config, zone, now)).toEqual(defaults);
  });

  it("keeps concrete dates and the original zone on refresh in another zone on a later day", () => {
    const filters = { ...defaults, interval: "month", currency: "USD" } as const;
    const params = new URLSearchParams(writeReportFilters(filters));
    expect(params.get("to")).toBe("2026-04-01");
    expect(readReportFilters(params, config, "UTC", new Date("2027-01-01"))).toEqual(filters);
    expect(reportRequest(filters)).toEqual({ ok: true, options: { ...filters, to: "2026-04-02" } });
  });

  it("only identifies presets that still match the dates in the saved zone", () => {
    for (const preset of ["today", "7", "30"] as const) {
      const filters = { ...defaults, ...presetDates(preset, zone, now) };
      expect(selectedPreset(filters, now)).toBe(preset);
      expect(selectedPreset(filters, new Date("2026-04-02"))).toBe("custom");
    }
  });

  it("uses safe defaults for unsupported settings", () => {
    const params = new URLSearchParams("interval=week&currency=ABC");
    expect(readReportFilters(params, config, zone, now)).toEqual(defaults);
  });

  it.each([
    "Asia/Kolkata",
    "America/Argentina/Buenos_Aires",
    "Europe/Kyiv",
    "Europe/Kiev",
    "Europe/KYIV",
    "europe/kiev",
    "America/new_York",
    "utc",
    "UTC",
    "CET",
    "garbage",
    "Bad/Zone",
    " UTC ",
    "x".repeat(65),
  ])("keeps %s verbatim in presets, the request and URL", (timeZone) => {
    const filters = readReportFilters(new URLSearchParams({ timeZone }), config, zone, now);
    expect(filters.timeZone).toBe(timeZone);
    expect(selectedPreset(filters, now)).toBe("30");
    expect(reportRequest(filters)).toMatchObject({ ok: true, options: { timeZone } });
    expect(new URLSearchParams(writeReportFilters(filters)).get("timeZone")).toBe(timeZone);
  });

  it.each([
    ["2024-02-29", "2024-02-29", "2024-03-01"],
    ["2024-01-01", "2024-12-31", "2025-01-01"],
    ["2000-01-01", "2000-01-01", "2000-01-02"],
    ["2199-12-31", "2199-12-31", "2200-01-01"],
  ])("includes both %s and %s", (from, to, exclusive) => {
    expect(reportRequest({ ...defaults, from, to })).toEqual({
      ok: true,
      options: { ...defaults, from, to: exclusive },
    });
  });

  it.each([
    ["from=2026-02-29&to=2026-03-01", "from", "date"],
    ["from=1999-12-31&to=2000-01-01", "from", "date"],
    ["from=2199-12-31&to=2200-01-01", "to", "date"],
    ["from=2026-01-01", "to", "date"],
    ["from=&to=", "from", "date"],
    ["from=2026-01-02&to=2026-01-01", "to", "order"],
    ["from=2024-01-01&to=2025-01-01", "to", "length"],
  ])("builds no request for %s", (search, field, reason) => {
    const filters = readReportFilters(new URLSearchParams(search), config, zone, now);
    expect(reportRequest(filters)).toEqual({ ok: false, field, message: `report.error.${reason}` });
  });
});
