import { z } from "zod";
import { timestampSchema, uuidSchema } from "../../common/openapi-formats.js";
import { COD_ATTENTION_CODES } from "../cod/cod-attention.repository.js";
import { moneySchema } from "../orders.schemas.js";

// The cash-on-delivery members of the admin order view (ADR 0063 §9, §10; docs/api/orders.md), in their own file so the
// order detail schema and the COD request schemas can both use them without importing each other.

export const adminCodPayoutSchema = z
  .object({
    payoutReference: z.string(),
    gross: moneySchema,
    net: moneySchema.nullable(),
    createdAt: timestampSchema,
  })
  .meta({ description: "The payout line that settled a COD order (ADR 0063 §4)." });

export const adminCodAttentionSchema = z.object({
  id: uuidSchema,
  code: z.enum(COD_ATTENTION_CODES),
  shipmentId: uuidSchema.nullable(),
  payoutReference: z.string().nullable(),
  amount: moneySchema.nullable(),
  createdAt: timestampSchema,
  resolvedAt: timestampSchema.nullable(),
  resolvedBy: uuidSchema
    .nullable()
    .meta({ description: "Null while open and once that admin user was deleted." }),
  resolutionNote: z.string().nullable(),
});

export type AdminCodPayout = z.output<typeof adminCodPayoutSchema>;
export type AdminCodAttention = z.output<typeof adminCodAttentionSchema>;
