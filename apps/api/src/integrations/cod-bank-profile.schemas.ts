import { COD_BANK_PROFILE_LIMITS, isCodContractNumber, isUkrainianIban } from "@fluxkit/core";
import { z } from "zod";
import { validationFailed } from "../common/problem.js";
import { currentPassword } from "./integrations.schemas.js";

const limits = COD_BANK_PROFILE_LIMITS;
const bankFields = {
  contractNumber: z
    .string()
    .min(limits.contractNumberMinLength)
    .max(limits.contractNumberMaxLength)
    .refine(isCodContractNumber)
    .meta({ pattern: limits.contractNumberPattern.source }),
  merchantTaxId: z.string().regex(limits.merchantTaxIdPattern),
  iban: z.string().length(limits.ibanLength).regex(limits.ibanPattern).refine(isUkrainianIban),
  currency: z.literal(limits.currency),
};

export const putCodBankProfileSchema = z.strictObject({
  expectedVersion: z.number().int().min(0).max(limits.maxVersion),
  currentPassword,
  ...bankFields,
});

const codBankProfileViewSchema = z.strictObject({
  id: z.string().meta({ format: "uuid" }),
  version: z.number().int().min(1).max(limits.maxVersion),
  createdAt: z.iso.datetime(),
  ...bankFields,
});

export const getCodBankProfileResponseSchema = z.strictObject({
  profile: codBankProfileViewSchema.nullable(),
});
export const putCodBankProfileResponseSchema = z.strictObject({
  profile: codBankProfileViewSchema,
});

export type PutCodBankProfileBody = z.infer<typeof putCodBankProfileSchema>;
export type GetCodBankProfileResponse = z.infer<typeof getCodBankProfileResponseSchema>;
export type PutCodBankProfileResponse = z.infer<typeof putCodBankProfileResponseSchema>;

/** Unknown property names can carry bank details. Keep validation errors limited to fixed field names and codes. */
export function parseCodBankProfileBody(body: unknown): PutCodBankProfileBody {
  const result = putCodBankProfileSchema.safeParse(body);
  if (result.success) return result.data;
  throw validationFailed(
    result.error.issues.map((issue) => {
      const field = issue.path[0];
      return {
        path:
          typeof field === "string" && Object.hasOwn(putCodBankProfileSchema.shape, field)
            ? field
            : "",
        code: issue.code === "unrecognized_keys" ? "unknown_field" : "invalid",
      };
    }),
  );
}
