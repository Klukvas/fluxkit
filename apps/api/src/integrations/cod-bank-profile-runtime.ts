import {
  COD_BANK_PROFILE_LIMITS,
  isCodContractNumber,
  isCodMerchantTaxId,
  isUkrainianIban,
  type CodBankProfile,
} from "@fluxkit/core";
import { and, eq } from "drizzle-orm";
import { findPostgresError } from "../common/postgres-errors.js";
import type { Transaction } from "../common/transaction.js";
import { codBankProfileVersion } from "../database/schema/cod-bank-profile.js";

class CodBankProfileReadError extends Error {
  constructor(code: string | undefined) {
    const sqlstate = code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? code : "unknown";
    super(`COD bank profile read failed: stage=pinned sqlstate=${sqlstate}`);
  }
}

/** Only shipment preparation may resolve bank instructions. The returned closure is scoped to one create request. */
export async function resolvePinnedCodBankProfile(
  tx: Transaction,
  pin: string | null,
  expectedProvider: string,
  expectedCurrency: string,
): Promise<(() => CodBankProfile) | undefined> {
  if (pin === null || expectedCurrency !== COD_BANK_PROFILE_LIMITS.currency) return undefined;
  const row = await readPinnedRow(tx, pin, expectedProvider);
  if (
    row === undefined ||
    row.currency !== expectedCurrency ||
    !isCodContractNumber(row.contractNumber) ||
    !isCodMerchantTaxId(row.merchantTaxId) ||
    !isUkrainianIban(row.iban)
  ) {
    return undefined;
  }
  const bank = Object.freeze({ ...row, currency: expectedCurrency });
  return () => bank;
}

async function readPinnedRow(tx: Transaction, pin: string, providerCode: string) {
  try {
    const [row] = await tx
      .select({
        currency: codBankProfileVersion.currency,
        contractNumber: codBankProfileVersion.contractNumber,
        merchantTaxId: codBankProfileVersion.merchantTaxId,
        iban: codBankProfileVersion.iban,
      })
      .from(codBankProfileVersion)
      .where(
        and(
          eq(codBankProfileVersion.id, pin),
          eq(codBankProfileVersion.providerCode, providerCode),
        ),
      );
    return row;
  } catch (error) {
    // Drizzle's cause chain can include SQL, parameters or carrier-controlled values. Do not retain it.
    const code = findPostgresError(error)?.code;
    throw new CodBankProfileReadError(code);
  }
}
