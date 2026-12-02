import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUser } from "./admin-auth.js";

/** Append-only payout instructions per carrier (ADR 0064). Migration 0030 guards changes and retention. */
export const codBankProfileVersion = pgTable(
  "cod_bank_profile_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    providerCode: text("provider_code").notNull(),
    version: integer("version").notNull(),
    contractNumber: text("contract_number").notNull(),
    merchantTaxId: text("merchant_tax_id").notNull(),
    iban: text("iban").notNull(),
    currency: text("currency").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by"),
  },
  (t) => [
    foreignKey({
      name: "cod_bank_profile_version_created_by_fkey",
      columns: [t.createdBy],
      foreignColumns: [adminUser.id],
    }).onDelete("set null"),
    unique("cod_bank_profile_version_provider_version_key").on(t.providerCode, t.version),
    check(
      "cod_bank_profile_version_provider_code_check",
      sql`${t.providerCode} COLLATE "C" ~ '^[a-z][a-z0-9_]{0,63}$'`,
    ),
    check("cod_bank_profile_version_version_check", sql`${t.version} > 0`),
    check(
      "cod_bank_profile_version_contract_number_check",
      sql`char_length(${t.contractNumber}) BETWEEN 1 AND 64 AND ${t.contractNumber} = btrim(${t.contractNumber}) AND ${t.contractNumber} COLLATE "C" !~ '[^ -~]'`,
    ),
    check(
      "cod_bank_profile_version_merchant_tax_id_check",
      sql`${t.merchantTaxId} COLLATE "C" ~ '^([0-9]{8}|[0-9]{10})$'`,
    ),
    check(
      "cod_bank_profile_version_iban_check",
      sql`${t.iban} COLLATE "C" ~ '^UA[0-9]{8}[A-Z0-9]{19}$'`,
    ),
    check("cod_bank_profile_version_currency_check", sql`${t.currency} = 'UAH'`),
  ],
);
