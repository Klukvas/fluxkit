import { checkPersonalDataInventory } from "@fluxkit/core";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as entry from "./index.js";
import { COUPON_TABLES } from "./schema.js";

function schemaTables() {
  return COUPON_TABLES.map((table) => ({
    name: getTableName(table),
    columns: Object.values(getTableColumns(table)).map((column) => column.name),
  }));
}

/* ADR 0049, E3 and discounts plan 10: every coupon column is classified "none, not_applicable", exported from the entry. */
describe("the coupons personal-data inventory", () => {
  it("classifies every column of every coupons table, with no entry left over", () => {
    expect(checkPersonalDataInventory(entry.personalDataInventory, schemaTables())).toEqual([]);
  });

  it("holds no personal data: every column is none, not applicable to export and erasure", () => {
    const columns = Object.values(entry.personalDataInventory).flatMap((table) =>
      Object.values(table),
    );
    expect(columns.length).toBe(25);
    for (const column of columns) {
      expect(column).toEqual({
        class: "none",
        ref: "FEATURE-COUPONS",
        export: "not_applicable",
        erasure: "not_applicable",
      });
    }
  });

  it("is a real check: a missing column and a stray entry are reported", () => {
    const coupon = entry.personalDataInventory["coupon"] ?? {};
    const rest = Object.fromEntries(
      Object.entries(coupon).filter(([column]) => column !== "per_customer_limit"),
    );
    const withoutColumn = { ...entry.personalDataInventory, coupon: rest };
    expect(checkPersonalDataInventory(withoutColumn, schemaTables())).toEqual([
      "coupon.per_customer_limit: column has no inventory entry",
    ]);
    const idEntry = coupon["id"];
    if (idEntry === undefined) throw new Error("The inventory has no id entry.");
    const stray = {
      ...entry.personalDataInventory,
      coupon: { ...coupon, customer_id: idEntry },
    };
    expect(checkPersonalDataInventory(stray, schemaTables())).toEqual([
      "coupon.customer_id: entry for a column that does not exist",
    ]);
  });

  it("is exported from the package entry next to featureModule", () => {
    expect(entry.featureModule).toBe(entry.CouponsFeatureModule);
    expect(Object.keys(entry.personalDataInventory).sort()).toEqual([
      "coupon",
      "coupon_category",
      "coupon_currency",
      "coupon_product",
      "coupon_variant",
    ]);
  });
});
