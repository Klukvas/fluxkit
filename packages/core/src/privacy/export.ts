import {
  savedAddressPlace,
  type SavedAddressPlace,
  type SavedPickupPoint,
} from "../customers/saved-address.js";

/*
 * The personal-data export document `fluxkit.personal-data-export/v1` (ADR 0033 decision 7; a public contract, see
 * `docs/contracts/personal-data-export.md`). `buildPersonalDataExport` takes facts the API has already selected for one
 * subject and copies ONLY the keys listed here, in a fixed order, with times as ISO strings and money as minor-unit
 * integers with a currency. Extra keys in the facts (hashes, internal ids, idempotency keys, provider references) are never
 * copied, so a careless query cannot leak them. Pure: the clock is the `generatedAt` fact.
 * The document does not state any legal role of the processors it lists.
 * TODO(fluxkit): legal review of the processor list wording before an EU launch.
 */

export const PERSONAL_DATA_EXPORT_FORMAT = "fluxkit.personal-data-export/v1";

/** Key names a document must never contain (any depth). `findForbiddenExportKeys` also flags secret-looking and `*Id` keys. */
export const EXPORT_FORBIDDEN_KEYS = Object.freeze([
  "passwordHash",
  "tokenHash",
  "accessTokenHash",
  "requestFingerprint",
  "idempotencyKey",
  "providerRef",
  "providerPaymentId",
  "redirectUrl",
  "actorAdminId",
  "createdBy",
  "failedLoginCount",
  "lockedUntil",
] as const);

/** `passwordChangedAt` is a date the person may see; a key that IS a password (or ends in one) is not. */
const SECRET_LOOKING = /(hash|secret|token|idempotency|fingerprint|^password$|Password$)/i;
const INTERNAL_ID = /(^id$|Id$)/;

function isForbiddenKey(key: string): boolean {
  return (
    (EXPORT_FORBIDDEN_KEYS as readonly string[]).includes(key) ||
    SECRET_LOOKING.test(key) ||
    INTERNAL_ID.test(key)
  );
}

/** Paths (`a.b[2].c`) of every forbidden key in a document or any other JSON-like value. Empty means clean. */
export function findForbiddenExportKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      findForbiddenExportKeys(entry, `${path}[${String(index)}]`),
    );
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    return Object.entries(value).flatMap(([key, entry]) => {
      const here = path === "" ? key : `${path}.${key}`;
      return [...(isForbiddenKey(key) ? [here] : []), ...findForbiddenExportKeys(entry, here)];
    });
  }
  return [];
}

export interface ExportAddressFacts {
  readonly countryCode: string;
  readonly region?: string;
  readonly city?: string;
  readonly postalCode?: string;
  readonly line1?: string;
  readonly line2?: string;
  readonly recipientFirstName?: string;
  readonly recipientLastName?: string;
  readonly recipientPhone?: string;
}

export interface ExportContactFacts {
  readonly email: string | null;
  readonly phone: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
}

export interface ExportAccountFacts {
  readonly email: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly phone: string | null;
  readonly isActive: boolean;
  readonly emailVerifiedAt: Date | null;
  readonly emailConfirmedInSessionAt: Date | null;
  readonly lastLoginAt: Date | null;
  readonly passwordChangedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ExportLineFacts {
  readonly position: number;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly optionValues: Readonly<Record<string, string>> | null;
  readonly unitAmount: number;
  readonly compareAtAmount: number | null;
  readonly quantity: number;
  readonly lineTotal: number;
  /** The line's share of the order's discount (minor units, 0 without one; discounts plan 10). */
  readonly discountAmount?: number;
  readonly currency: string;
  readonly requiresShipping: boolean;
}

export interface ExportAdjustmentFacts {
  readonly kind: string;
  readonly code: string;
  readonly label: string;
  readonly amount: number;
  readonly includedInPrice: boolean;
  readonly source: string;
}

export interface ExportShippingMethodFacts {
  readonly methodCode: string;
  readonly kind: string;
  readonly providerCode: string | null;
  readonly title: string;
  readonly amount: number;
  /** The shipping share of the order's discount (minor units, 0 without one). */
  readonly discountAmount?: number;
  /** The carrier's estimate shown at checkout, when the shop recorded one. */
  readonly estimatedCarrierAmount?: number | null;
  readonly currency: string;
  /** Public pickup point data of the carrier, or null. */
  readonly destination: Readonly<Record<string, unknown>> | null;
}

/** The order's immutable discount snapshot (`order_discount`), without its internal ids. */
export interface ExportOrderDiscountFacts {
  readonly source: string;
  readonly revision: number;
  readonly code: string;
  readonly type: string;
  readonly currency: string;
  readonly basisPoints: number | null;
  readonly configuredAmount: number | null;
  readonly merchandiseAmount: number;
  readonly shippingAmount: number;
  readonly createdAt: Date;
}

export interface ExportShipmentFacts {
  readonly providerCode: string;
  readonly status: string;
  readonly trackingNumber: string | null;
  readonly createdAt: Date;
  readonly deliveredAt: Date | null;
  /** Cash on delivery (ADR 0063 §6, §8): the amount the carrier was asked to collect, and what it confirmed; else null. */
  readonly codAmount?: number | null;
  readonly codCurrency?: string | null;
  readonly codConfirmedAmount?: number | null;
  readonly codConfirmedCurrency?: string | null;
}

/** The payout line of a settled cash-on-delivery order (ADR 0063 §4): accounting data, no admin id. */
export interface ExportCodPayoutFacts {
  readonly carrier: string;
  readonly waybill: string;
  readonly payoutReference: string;
  readonly grossAmount: number;
  readonly netAmount: number | null;
  readonly currency: string;
  readonly createdAt: Date;
}

export interface ExportRefundFacts {
  readonly amount: number;
  readonly currency: string;
  readonly status: string;
  readonly reason: string;
  readonly createdAt: Date;
  /** An operator's evidence resolution (ADR 0062 §5): its outcome and time only, never the evidence or the actor. */
  readonly resolutionOutcome: string | null;
  readonly resolvedAt: Date | null;
}

export interface ExportPaymentFacts {
  readonly providerCode: string;
  readonly status: string;
  readonly amount: number;
  readonly currency: string;
  readonly refundedAmount: number;
  readonly cardSystem: string | null;
  readonly cardLast4: string | null;
  readonly createdAt: Date;
  readonly refunds: readonly ExportRefundFacts[];
}

export interface ExportStatusChangeFacts {
  readonly fromStatus: string | null;
  readonly toStatus: string;
  readonly actorType: string;
  readonly reason: string | null;
  readonly createdAt: Date;
}

export interface ExportOrderFacts {
  readonly paymentMethod?: string | null;
  readonly number: string;
  readonly status: string;
  readonly locale: string;
  readonly currency: string;
  readonly subtotalAmount: number;
  readonly shippingTotal: number;
  readonly discountTotal: number;
  readonly taxTotal: number;
  readonly totalAmount: number;
  readonly placedAt: Date;
  readonly expiresAt: Date;
  readonly paidAt: Date | null;
  readonly customerAttachedAt: Date | null;
  readonly fulfilledAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly expiredAt: Date | null;
  readonly cancellationReason: string | null;
  readonly paymentReference: string | null;
  readonly contact: ExportContactFacts;
  readonly shippingAddress: ExportAddressFacts | null;
  readonly billingAddress: ExportAddressFacts | null;
  readonly lines: readonly ExportLineFacts[];
  readonly adjustments: readonly ExportAdjustmentFacts[];
  readonly shippingMethod: ExportShippingMethodFacts | null;
  /** The discount snapshot, or null for an order placed without a discount. */
  readonly discount?: ExportOrderDiscountFacts | null;
  readonly shipments: readonly ExportShipmentFacts[];
  readonly payments: readonly ExportPaymentFacts[];
  readonly statusHistory: readonly ExportStatusChangeFacts[];
  /** A closed COD order's evidence reference (operator free text, ADR 0063 §3); null otherwise and after anonymisation. */
  readonly codClosureEvidence?: string | null;
  /** The payout line of a settled COD order; null otherwise. */
  readonly codPayout?: ExportCodPayoutFacts | null;
}

export interface ExportMailFacts {
  readonly templateKey: string;
  readonly locale: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly sentAt: Date | null;
}

export interface ExportEmailSuppressionFacts {
  readonly reason: string;
  readonly sourceProvider: string;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
}

export interface ExportSessionFacts {
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
}

export interface ExportCartFacts {
  readonly lines: readonly {
    readonly sku: string;
    readonly title: string;
    readonly quantity: number;
    readonly seenUnitAmount: number;
    readonly seenCurrency: string;
  }[];
  /** The discount code selected in the cart, or null. */
  readonly discountSelection?: { readonly source: string; readonly code: string } | null;
}

export interface ExportProcessorFacts {
  readonly kind: "email" | "payment" | "shipping";
  readonly name: string;
}

type ExportSavedAddressPlace =
  | { readonly kind: "address"; readonly address: SavedAddressPlace }
  | {
      readonly kind: "pickup_point";
      readonly pickupPoint: Pick<
        SavedPickupPoint,
        "number" | "kind" | "cityName" | "description"
      > & { readonly providerCode: string };
    };

export type ExportSavedAddressFacts = ExportSavedAddressPlace & {
  readonly isDefault: boolean;
  readonly lastUsedAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

function savedAddress(facts: ExportSavedAddressFacts) {
  const dates = {
    isDefault: facts.isDefault,
    lastUsedAt: iso(facts.lastUsedAt),
    createdAt: iso(facts.createdAt),
    updatedAt: iso(facts.updatedAt),
  };
  if (facts.kind === "address") {
    return { kind: facts.kind, ...dates, address: savedAddressPlace(facts.address) };
  }
  const { providerCode, number, kind, cityName, description } = facts.pickupPoint;
  return {
    kind: facts.kind,
    ...dates,
    pickupPoint: { providerCode, number, kind, cityName, description },
  };
}

export interface PersonalDataExportFacts {
  readonly generatedAt: Date;
  readonly subject: { readonly kind: "customer" | "email" };
  readonly account: ExportAccountFacts | null;
  readonly addresses?: readonly ExportSavedAddressFacts[];
  readonly orders: readonly ExportOrderFacts[];
  readonly mail: readonly ExportMailFacts[];
  readonly emailSuppressions?: readonly ExportEmailSuppressionFacts[];
  readonly sessions: readonly ExportSessionFacts[];
  readonly cart: ExportCartFacts | null;
  readonly processors: readonly ExportProcessorFacts[];
}

const iso = (date: Date): string => date.toISOString();
const isoOrNull = (date: Date | null): string | null => (date === null ? null : iso(date));

function address(facts: ExportAddressFacts | null) {
  if (facts === null) return null;
  return {
    countryCode: facts.countryCode,
    ...(facts.region === undefined ? {} : { region: facts.region }),
    ...(facts.city === undefined ? {} : { city: facts.city }),
    ...(facts.postalCode === undefined ? {} : { postalCode: facts.postalCode }),
    ...(facts.line1 === undefined ? {} : { line1: facts.line1 }),
    ...(facts.line2 === undefined ? {} : { line2: facts.line2 }),
    ...(facts.recipientFirstName === undefined
      ? {}
      : { recipientFirstName: facts.recipientFirstName }),
    ...(facts.recipientLastName === undefined
      ? {}
      : { recipientLastName: facts.recipientLastName }),
    ...(facts.recipientPhone === undefined ? {} : { recipientPhone: facts.recipientPhone }),
  };
}

/** Public data of a pickup point: only keys that are not secret-looking or internal ids, shallow copies of simple values. */
function publicRecord(
  record: Readonly<Record<string, unknown>> | null,
): Record<string, string | number | boolean | null> | null {
  if (record === null) return null;
  const result: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(record)) {
    if (isForbiddenKey(key)) continue;
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
      result[key] = value as string | number | boolean | null;
    }
  }
  return result;
}

function optionValues(
  values: Readonly<Record<string, string>> | null,
): Record<string, string> | null {
  if (values === null) return null;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!isForbiddenKey(key) && typeof value === "string") result[key] = value;
  }
  return result;
}

function orderDiscount(facts: ExportOrderDiscountFacts | null) {
  return facts === null
    ? null
    : {
        source: facts.source,
        revision: facts.revision,
        code: facts.code,
        type: facts.type,
        currency: facts.currency,
        basisPoints: facts.basisPoints,
        configuredAmount: facts.configuredAmount,
        merchandiseAmount: facts.merchandiseAmount,
        shippingAmount: facts.shippingAmount,
        createdAt: iso(facts.createdAt),
      };
}

function discountSelection(facts: { readonly source: string; readonly code: string } | null) {
  return facts === null ? null : { source: facts.source, code: facts.code };
}

function shipmentCashOnDelivery(facts: ExportShipmentFacts) {
  const amount = facts.codAmount ?? null;
  const currency = facts.codCurrency ?? null;
  return amount === null || currency === null
    ? null
    : {
        amount,
        currency,
        confirmedAmount: facts.codConfirmedAmount ?? null,
        confirmedCurrency: facts.codConfirmedCurrency ?? null,
      };
}

function codPayout(facts: ExportCodPayoutFacts | null) {
  return facts === null
    ? null
    : {
        carrier: facts.carrier,
        waybill: facts.waybill,
        payoutReference: facts.payoutReference,
        grossAmount: facts.grossAmount,
        netAmount: facts.netAmount,
        currency: facts.currency,
        createdAt: iso(facts.createdAt),
      };
}

function order(facts: ExportOrderFacts) {
  return {
    number: facts.number,
    status: facts.status,
    locale: facts.locale,
    currency: facts.currency,
    subtotalAmount: facts.subtotalAmount,
    shippingTotal: facts.shippingTotal,
    discountTotal: facts.discountTotal,
    taxTotal: facts.taxTotal,
    totalAmount: facts.totalAmount,
    placedAt: iso(facts.placedAt),
    expiresAt: iso(facts.expiresAt),
    paidAt: isoOrNull(facts.paidAt),
    customerAttachedAt: isoOrNull(facts.customerAttachedAt),
    fulfilledAt: isoOrNull(facts.fulfilledAt),
    cancelledAt: isoOrNull(facts.cancelledAt),
    expiredAt: isoOrNull(facts.expiredAt),
    cancellationReason: facts.cancellationReason,
    paymentReference: facts.paymentReference,
    paymentMethod: facts.paymentMethod ?? null,
    contact: {
      email: facts.contact.email,
      phone: facts.contact.phone,
      firstName: facts.contact.firstName,
      lastName: facts.contact.lastName,
    },
    shippingAddress: address(facts.shippingAddress),
    billingAddress: address(facts.billingAddress),
    lines: facts.lines.map((line) => ({
      position: line.position,
      sku: line.sku,
      productTitle: line.productTitle,
      variantTitle: line.variantTitle,
      optionValues: optionValues(line.optionValues),
      unitAmount: line.unitAmount,
      compareAtAmount: line.compareAtAmount,
      quantity: line.quantity,
      lineTotal: line.lineTotal,
      discountAmount: line.discountAmount ?? 0,
      currency: line.currency,
      requiresShipping: line.requiresShipping,
    })),
    adjustments: facts.adjustments.map((adjustment) => ({
      kind: adjustment.kind,
      code: adjustment.code,
      label: adjustment.label,
      amount: adjustment.amount,
      includedInPrice: adjustment.includedInPrice,
      source: adjustment.source,
    })),
    shippingMethod:
      facts.shippingMethod === null
        ? null
        : {
            methodCode: facts.shippingMethod.methodCode,
            kind: facts.shippingMethod.kind,
            providerCode: facts.shippingMethod.providerCode,
            title: facts.shippingMethod.title,
            amount: facts.shippingMethod.amount,
            discountAmount: facts.shippingMethod.discountAmount ?? 0,
            estimatedCarrierAmount: facts.shippingMethod.estimatedCarrierAmount ?? null,
            currency: facts.shippingMethod.currency,
            destination: publicRecord(facts.shippingMethod.destination),
          },
    discount: orderDiscount(facts.discount ?? null),
    shipments: facts.shipments.map((shipment) => ({
      providerCode: shipment.providerCode,
      status: shipment.status,
      trackingNumber: shipment.trackingNumber,
      createdAt: iso(shipment.createdAt),
      deliveredAt: isoOrNull(shipment.deliveredAt),
      cashOnDelivery: shipmentCashOnDelivery(shipment),
    })),
    payments: facts.payments.map((payment) => ({
      providerCode: payment.providerCode,
      status: payment.status,
      amount: payment.amount,
      currency: payment.currency,
      refundedAmount: payment.refundedAmount,
      cardSystem: payment.cardSystem,
      cardLast4: payment.cardLast4,
      createdAt: iso(payment.createdAt),
      refunds: payment.refunds.map((refund) => ({
        amount: refund.amount,
        currency: refund.currency,
        status: refund.status,
        reason: refund.reason,
        createdAt: iso(refund.createdAt),
        resolutionOutcome: refund.resolutionOutcome,
        resolvedAt: isoOrNull(refund.resolvedAt),
      })),
    })),
    statusHistory: facts.statusHistory.map((change) => ({
      fromStatus: change.fromStatus,
      toStatus: change.toStatus,
      actorType: change.actorType,
      reason: change.reason,
      createdAt: iso(change.createdAt),
    })),
    codClosureEvidence: facts.codClosureEvidence ?? null,
    codPayout: codPayout(facts.codPayout ?? null),
  };
}

export type PersonalDataExport = ReturnType<typeof buildPersonalDataExport>;

export function buildPersonalDataExport(facts: PersonalDataExportFacts) {
  if (Number.isNaN(facts.generatedAt.getTime())) {
    throw new RangeError("The export time is not a valid date");
  }
  return {
    format: PERSONAL_DATA_EXPORT_FORMAT,
    generatedAt: iso(facts.generatedAt),
    subject: { kind: facts.subject.kind },
    account:
      facts.account === null
        ? null
        : {
            email: facts.account.email,
            firstName: facts.account.firstName,
            lastName: facts.account.lastName,
            phone: facts.account.phone,
            isActive: facts.account.isActive,
            emailVerifiedAt: isoOrNull(facts.account.emailVerifiedAt),
            emailConfirmedInSessionAt: isoOrNull(facts.account.emailConfirmedInSessionAt),
            lastLoginAt: isoOrNull(facts.account.lastLoginAt),
            passwordChangedAt: isoOrNull(facts.account.passwordChangedAt),
            createdAt: iso(facts.account.createdAt),
            updatedAt: iso(facts.account.updatedAt),
          },
    addresses: facts.account === null ? [] : (facts.addresses ?? []).map(savedAddress),
    orders: facts.orders.map(order),
    mail: facts.mail.map((mail) => ({
      templateKey: mail.templateKey,
      locale: mail.locale,
      status: mail.status,
      createdAt: iso(mail.createdAt),
      sentAt: isoOrNull(mail.sentAt),
    })),
    emailSuppressions: (facts.emailSuppressions ?? []).map((entry) => ({
      reason: entry.reason,
      sourceProvider: entry.sourceProvider,
      firstSeenAt: iso(entry.firstSeenAt),
      lastSeenAt: iso(entry.lastSeenAt),
    })),
    sessions: facts.sessions.map((session) => ({
      createdAt: iso(session.createdAt),
      lastSeenAt: iso(session.lastSeenAt),
    })),
    cart:
      facts.cart === null
        ? null
        : {
            lines: facts.cart.lines.map((line) => ({
              sku: line.sku,
              title: line.title,
              quantity: line.quantity,
              seenUnitAmount: line.seenUnitAmount,
              seenCurrency: line.seenCurrency,
            })),
            discountSelection: discountSelection(facts.cart.discountSelection ?? null),
          },
    processors: facts.processors.map((processor) => ({
      kind: processor.kind,
      name: processor.name,
    })),
  };
}
