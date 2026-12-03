import { PICKUP_POINT_KINDS, type PersonalDataExport } from "@fluxkit/core";
import type { Response } from "express";
import { z } from "zod";

import { savedAddressPlaceSchema } from "../../customers/addresses/saved-address.schemas.js";

const addressExportMetadata = {
  isDefault: z.boolean(),
  lastUsedAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};
const addressExportSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("address"),
    ...addressExportMetadata,
    address: savedAddressPlaceSchema,
  }),
  z.strictObject({
    kind: z.literal("pickup_point"),
    ...addressExportMetadata,
    pickupPoint: z.strictObject({
      providerCode: z.string(),
      number: z.string(),
      kind: z.enum(PICKUP_POINT_KINDS),
      cityName: z.string(),
      description: z.string(),
    }),
  }),
]);

/** `personal-data-<YYYY-MM-DD>.json`, the date of `generatedAt` (UTC). */
export function exportFilename(document: PersonalDataExport): string {
  return `personal-data-${document.generatedAt.slice(0, 10)}.json`;
}

/** A download, never cached (ADR 0033 decision 7). The JSON body itself is written by Nest. */
export function setExportHeaders(response: Response, document: PersonalDataExport): void {
  response.setHeader("Content-Disposition", `attachment; filename="${exportFilename(document)}"`);
  response.setHeader("Cache-Control", "no-store");
}

/** OpenAPI description of the document; the keys and rules are `docs/contracts/personal-data-export.md`. */
export const personalDataExportSchema = z
  .object({
    format: z.literal("fluxkit.personal-data-export/v1"),
    generatedAt: z.string().meta({ format: "date-time" }),
    subject: z.object({ kind: z.enum(["customer", "email"]) }),
    account: z.record(z.string(), z.unknown()).nullable(),
    addresses: z.array(addressExportSchema),
    orders: z.array(z.record(z.string(), z.unknown())),
    mail: z.array(z.record(z.string(), z.unknown())),
    emailSuppressions: z.array(
      z.object({
        reason: z.enum(["hard_bounce", "complaint", "unsubscribe", "blocked"]),
        sourceProvider: z.string(),
        firstSeenAt: z.string().meta({ format: "date-time" }),
        lastSeenAt: z.string().meta({ format: "date-time" }),
      }),
    ),
    sessions: z.array(z.record(z.string(), z.unknown())),
    cart: z.record(z.string(), z.unknown()).nullable(),
    processors: z.array(
      z.object({ kind: z.enum(["email", "payment", "shipping"]), name: z.string() }),
    ),
  })
  .meta({
    description:
      "The personal-data export `fluxkit.personal-data-export/v1` (docs/contracts/personal-data-export.md), sent as a download.",
  });
