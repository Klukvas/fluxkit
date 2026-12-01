import { COD_BANK_PROFILE_LIMITS } from "@fluxkit/core";
import { Inject, Injectable } from "@nestjs/common";
import { desc, eq } from "drizzle-orm";
import { AdminStepUpService } from "../auth/step-up/admin-step-up.service.js";
import { findPostgresError } from "../common/postgres-errors.js";
import { notFound, ruleViolation } from "../common/problem.js";
import { withTransaction, type DbExecutor, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { codBankProfileVersion } from "../database/schema/cod-bank-profile.js";
import { AdminAuditWriter } from "../privacy/audit/admin-audit.writer.js";
import type {
  GetCodBankProfileResponse,
  PutCodBankProfileBody,
  PutCodBankProfileResponse,
} from "./cod-bank-profile.schemas.js";
import { InstalledIntegrations } from "./installed-integrations.js";
import type { IntegrationActor } from "./integration-actor.js";
import { IntegrationsRepository } from "./integrations.repository.js";

const ACTION = "integration.cod_bank_profile_saved";
const PERMISSION = "integrations.manage";
type BankProfileRow = typeof codBankProfileVersion.$inferSelect;
type BankProfileView = PutCodBankProfileResponse["profile"];
type WriteStage = "transaction" | "insert" | "audit" | "commit";

/** Keep only safe diagnostics and leave the original failure out of the problem filter's cause chain. */
class CodBankProfileWriteError extends Error {
  constructor(stage: WriteStage, code: string) {
    const sqlstate = /^[0-9A-Z]{5}$/.test(code) ? code : "unknown";
    super(`COD bank profile write failed: stage=${stage} sqlstate=${sqlstate}`);
  }
}

@Injectable()
export class CodBankProfileService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(IntegrationsRepository) private readonly repository: IntegrationsRepository,
    @Inject(InstalledIntegrations) private readonly installed: InstalledIntegrations,
    @Inject(AdminStepUpService) private readonly stepUp: AdminStepUpService,
    @Inject(AdminAuditWriter) private readonly audit: AdminAuditWriter,
  ) {}

  async get(id: string): Promise<GetCodBankProfileResponse> {
    const providerCode = await this.resolveShippingProvider(id);
    const row = await this.latest(this.db, providerCode);
    return { profile: row === undefined ? null : viewOf(row) };
  }

  async put(
    actor: IntegrationActor,
    id: string,
    body: PutCodBankProfileBody,
  ): Promise<PutCodBankProfileResponse> {
    const providerCode = await this.resolveShippingProvider(id);
    const current = await this.latest(this.db, providerCode);
    nextVersion(current, body.expectedVersion);
    const verified = await this.stepUp.verify({
      principal: actor.principal,
      currentPassword: body.currentPassword,
      clientAddress: actor.clientAddress,
      operation: ACTION,
    });

    let stage: WriteStage = "transaction";
    try {
      return await withTransaction(this.db, async (transaction) => {
        await this.stepUp.assertStillValid(transaction, verified, PERMISSION);
        // The parent also serializes first saves, when there is no profile row to lock.
        const locked = await this.repository.findByIdForUpdate(id, transaction);
        if (locked?.kind !== "shipping" || locked.providerCode !== providerCode) {
          throw notFound("Integration");
        }
        stage = "insert";
        const profile = await this.insert(transaction, providerCode, verified.userId, body);
        stage = "audit";
        await this.audit.record(transaction, verified.userId, {
          action: ACTION,
          targetKind: "integration",
          targetId: locked.id,
          detail: { versionId: profile.id },
        });
        stage = "commit";
        return { profile };
      });
    } catch (error) {
      const postgres = findPostgresError(error);
      if (postgres !== undefined) {
        throw new CodBankProfileWriteError(stage, postgres.code);
      }
      throw error;
    }
  }

  private async resolveShippingProvider(id: string): Promise<string> {
    const row = await this.repository.findById(id);
    if (
      row?.kind !== "shipping" ||
      (await this.installed.find("shipping", row.providerCode)) === undefined
    ) {
      throw notFound("Integration");
    }
    return row.providerCode;
  }

  private async latest(db: DbExecutor, providerCode: string): Promise<BankProfileRow | undefined> {
    const [row] = await db
      .select()
      .from(codBankProfileVersion)
      .where(eq(codBankProfileVersion.providerCode, providerCode))
      .orderBy(desc(codBankProfileVersion.version))
      .limit(1);
    return row;
  }

  private async insert(
    transaction: Transaction,
    providerCode: string,
    userId: string,
    body: PutCodBankProfileBody,
  ): Promise<BankProfileView> {
    const current = await this.latest(transaction, providerCode);
    const [inserted] = await transaction
      .insert(codBankProfileVersion)
      .values({
        providerCode,
        version: nextVersion(current, body.expectedVersion),
        createdBy: userId,
        contractNumber: body.contractNumber,
        merchantTaxId: body.merchantTaxId,
        iban: body.iban,
        currency: body.currency,
      })
      .returning();
    if (inserted === undefined) throw new Error("COD bank profile insert returned no row.");
    return viewOf(inserted);
  }
}

function nextVersion(current: BankProfileRow | undefined, expectedVersion: number): number {
  const version = current?.version ?? 0;
  if (version !== expectedVersion) {
    throw ruleViolation(
      "The COD bank profile changed. Read it again.",
      "cod_bank_profile_version_stale",
    );
  }
  if (version >= COD_BANK_PROFILE_LIMITS.maxVersion) {
    throw ruleViolation(
      "The COD bank profile version limit was reached.",
      "cod_bank_profile_version_exhausted",
    );
  }
  return version + 1;
}

function viewOf(row: BankProfileRow): BankProfileView {
  if (row.currency !== COD_BANK_PROFILE_LIMITS.currency) {
    throw new Error("Unexpected COD bank profile currency.");
  }
  return {
    id: row.id,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    contractNumber: row.contractNumber,
    merchantTaxId: row.merchantTaxId,
    iban: row.iban,
    currency: row.currency,
  };
}
