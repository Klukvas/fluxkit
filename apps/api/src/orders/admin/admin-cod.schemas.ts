import {
  canonicalPayoutReference,
  CATALOG_LIMITS,
  COD_PAYOUT_REFERENCE_MAX_LENGTH,
} from "@fluxkit/core";
import { z } from "zod";
import { timestampSchema, uuidSchema } from "../../common/openapi-formats.js";
import { COD_CLOSURE_DISPOSITIONS } from "../cod/cod-closure.service.js";
import { SHIPMENT_OPERATION_KINDS } from "../orders.schemas.js";
import { adminCodAttentionSchema } from "./admin-cod-view.schemas.js";
import { paymentAmountSchema, trimmedText } from "./admin-orders.schemas.js";

// Cash-on-delivery admin shapes (ADR 0063 §3, §4, §10; docs/api/orders.md). Money is judged by core `createMoney`; the
// payout reference by core `canonicalPayoutReference`, so the 400 here and the core rule are the same rule.

export const COD_TEXT_MAX_LENGTH = 500;
export const COD_ATTENTION_DEFAULT_PAGE_SIZE = 50;

const integerString = z.string().regex(/^\d{1,9}$/, "must be a non-negative integer");

const PAYOUT_REFERENCE_RULE = `must be 1 to ${String(COD_PAYOUT_REFERENCE_MAX_LENGTH)} characters of letters, digits, punctuation, symbols and spaces only (no control, invisible, combining or blank-looking characters)`;

const payoutReferenceSchema = z
  .string()
  .refine((value) => canonicalPayoutReference(value).ok, {
    message: PAYOUT_REFERENCE_RULE,
    params: { code: "invalid_payout_reference" },
  })
  .meta({
    description: `The carrier's payout reference (a bank or batch reference); trimmed and NFC-normalised, case kept; ${PAYOUT_REFERENCE_RULE}. One reference may cover several waybills.`,
  });

const grossSchema = paymentAmountSchema.refine((money) => money.amount >= 1, {
  path: ["amount"],
  message: "A payout gross is a positive amount.",
  params: { code: "not_positive" },
});

/** `POST /admin/orders/:id/cod-settlement`. */
export const codSettlementSchema = z
  .strictObject({
    payoutReference: payoutReferenceSchema,
    gross: grossSchema.meta({
      description:
        "What the carrier collected: must equal the order total exactly, in the order currency (integer minor units).",
    }),
    net: paymentAmountSchema.optional().meta({
      description:
        "What reached the shop after the carrier's fee, when known: 0 to the gross, in the gross currency. Omitted means unknown.",
    }),
  })
  .superRefine((body, context) => {
    if (body.net === undefined) {
      return;
    }
    if (body.net.currency !== body.gross.currency) {
      context.addIssue({
        code: "custom",
        path: ["net", "currency"],
        message: "must be the gross currency",
        params: { code: "currency_mismatch" },
      });
    } else if (body.net.amount > body.gross.amount) {
      context.addIssue({
        code: "custom",
        path: ["net", "amount"],
        message: "must not exceed the gross",
        params: { code: "net_above_gross" },
      });
    }
  });

/** `POST /admin/orders/:id/cod-closure`. */
export const codClosureSchema = z.strictObject({
  disposition: z.enum(COD_CLOSURE_DISPOSITIONS).meta({
    description:
      "`returned`: the parcel comes back (needs the pinned shipment in `returning`/`returned` or an `evidenceReference`); `lost`: the carrier confirmed the loss (always needs an `evidenceReference`).",
  }),
  reason: trimmedText(COD_TEXT_MAX_LENGTH).meta({
    description: `Why the order is closed; trimmed, 1 to ${String(COD_TEXT_MAX_LENGTH)} characters. Stored as the cancellation reason.`,
  }),
  evidenceReference: trimmedText(COD_TEXT_MAX_LENGTH)
    .optional()
    .meta({
      description: `The carrier's return or loss confirmation; trimmed, 1 to ${String(COD_TEXT_MAX_LENGTH)} characters. Free text: do not type personal data.`,
    }),
});

/** `POST /admin/orders/:id/cod-attention/:attentionId/resolve`. */
export const resolveCodAttentionSchema = z.strictObject({
  note: trimmedText(COD_TEXT_MAX_LENGTH).meta({
    description: `What was done about it; trimmed, 1 to ${String(COD_TEXT_MAX_LENGTH)} characters. Kept with the item; do not type personal data.`,
  }),
});

/** `GET /admin/cod-attention`. */
export const listCodAttentionQuerySchema = z.strictObject({
  limit: integerString
    .transform(Number)
    .pipe(z.number().int().min(1).max(CATALOG_LIMITS.maxPageSize))
    .default(COD_ATTENTION_DEFAULT_PAGE_SIZE),
  offset: integerString
    .transform(Number)
    .pipe(z.number().int().min(0).max(CATALOG_LIMITS.maxOffset))
    .default(0),
});

export type CodSettlementBody = z.output<typeof codSettlementSchema>;
export type CodClosureBody = z.output<typeof codClosureSchema>;
export type ResolveCodAttentionBody = z.output<typeof resolveCodAttentionSchema>;
export type ListCodAttentionQuery = z.output<typeof listCodAttentionQuerySchema>;

// ---- Responses ----

export const adminCodAttentionListSchema = z.object({
  items: z
    .array(adminCodAttentionSchema.extend({ orderId: uuidSchema, orderNumber: z.string() }))
    .meta({
      description: "Open items, oldest first.",
    }),
  total: z.number().int().min(0).meta({ description: "All open items." }),
  limit: z.number().int(),
  offset: z.number().int(),
  pastDispatchDeadline: z
    .array(z.object({ orderId: uuidSchema, orderNumber: z.string(), expiresAt: timestampSchema }))
    .meta({
      description:
        "Derived, at most 100, oldest deadline first: COD orders still awaiting dispatch past their deadline whose waybill is live or uncertain, which the expiry job leaves alone (ADR 0063 §5).",
    }),
  manualWaybillsNeeded: z
    .array(z.object({ orderId: uuidSchema, orderNumber: z.string(), expiresAt: timestampSchema }))
    .meta({
      description:
        "Derived, at most 100, oldest deadline first: manual COD orders awaiting dispatch without an active shipment (ADR 0066).",
    }),
  overdueClaims: z
    .array(
      z.object({
        orderId: uuidSchema,
        orderNumber: z.string(),
        shipmentId: uuidSchema,
        operation: z.enum(SHIPMENT_OPERATION_KINDS),
        claimedAt: timestampSchema,
      }),
    )
    .meta({
      description:
        "Derived, at most 100, oldest claim first: COD shipments whose carrier create or cancel claim has been open for 15 minutes or more (ADR 0063 §6). Reconcile, refresh or confirm absence; time alone never settles a claim.",
    }),
  blockedProfiles: z
    .array(
      z.object({
        orderId: uuidSchema,
        orderNumber: z.string(),
        reason: z.literal("cod_profile_unavailable"),
      }),
    )
    .optional()
    .meta({
      description:
        "Derived, at most 100: COD orders awaiting dispatch without an active shipment whose payout profile is missing or belongs to another carrier.",
    }),
});

export type AdminCodAttentionList = z.output<typeof adminCodAttentionListSchema>;
