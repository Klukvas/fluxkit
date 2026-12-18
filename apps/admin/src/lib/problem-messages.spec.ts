import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createTranslator, locales } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import {
  ORDER_AREA_REASON_CODES,
  describeOrderAreaFieldError,
  describeOrderAreaProblem,
} from "../areas/orders/order-reasons";
import { PRODUCT_AREA_REASON_CODES } from "../areas/products/product-reasons";
import { SHIPPING_AREA_REASON_CODES } from "../areas/shipping/shipping-reasons";
import { LAZY_FILE_LOADERS, eagerMessages } from "../messages";
import {
  KNOWN_PROBLEM_CODES,
  KNOWN_REASON_CODES,
  describeFailure,
  describeFieldError,
  describeProblem,
  type MessageDescriptor,
} from "./problem-messages";

const docsRoot = resolve(import.meta.dirname, "../../../../docs/api");
const openapi = JSON.parse(readFileSync(resolve(docsRoot, "openapi.json"), "utf8")) as {
  components: { schemas: { ProblemDetailsDoc: { properties: { code: { enum: string[] } } } } };
};
const apiProblemCodes = openapi.components.schemas.ProblemDetailsDoc.properties.code.enum;

/** The pages that document the admin routes and their errors (the store-only `cart.md` is not one of them). */
const ADMIN_DOCS = [
  "catalog.md",
  "pricing.md",
  "inventory.md",
  "orders.md",
  "customers.md",
  "auth.md",
  "media.md",
  "banners.md",
];

/**
 * Snake-case words in those pages that are NOT codes a problem answer can carry: column, table and cookie names, statuses,
 * availability values, cart notices, server log reasons, job results and store-only rules. Every other such word must
 * have an admin message.
 */
const NOT_ERROR_CODES = new Set([
  "access_expires_at",
  "access_token_hash",
  "actor_admin_id",
  "admin_user",
  "awaiting_customer",
  "awaiting_payment",
  "byte_size",
  "content_type",
  "created_at",
  "created_by",
  "create_unknown",
  "customer_auth_token",
  "customer_session",
  "expires_at",
  "first_attached_at",
  "fluxkit_admin_session",
  "fluxkit_cart",
  "fluxkit_customer_session",
  "in_stock",
  "inventory_level",
  "inventory_level_reserved_check",
  "ip_throttled",
  "last_login_at",
  "last_seen_at",
  "lines_dropped",
  "low_stock",
  "media_upload",
  "not_due",
  "on_hand",
  "order_item_reservation",
  "order_status_change",
  "out_of_stock",
  "option_changed",
  "pg_advisory_xact_lock",
  "placed_at",
  "quantity_capped",
  "release_unsold",
  "requires_shipping",
  "sales_order",
  "stock_movement",
  "storage_key",
  "text_pattern_ops",
  "unknown_account",
  "wrong_password",
  // Checkout method discovery states, not problem-answer or field-error codes (`zero_total` is also a COD waybill rule:
  // it has a message, `ORDER_AREA_REASON_CODES` of the orders area).
  "no_methods_configured",
  "provider_unavailable",
  "public_url_unavailable",
  "label_unavailable",
  // The discount snapshot table and a discount type of the order views (docs/api/orders.md), not codes.
  "order_discount",
  "free_shipping",
  // Cash on delivery (ADR 0063, docs/api/orders.md and jobs.md): a status, columns, stock effects, operations, an expiry outcome,
  // a shipment status, tables and attention item codes (shown in the order view, not problem answers).
  "fulfilled_unpaid",
  "payment_method",
  "expiry_held",
  "commit_all",
  "cod_settlement",
  "cod_closure",
  "waybill_pending",
  "in_transit",
  "cod_payout",
  "cod_attention",
  "partial_payout",
  "payout_after_closure",
  "cod_amount_unconfirmed",
  "waybill_cancelled_after_dispatch",
  "waybill_returned_before_dispatch",
  "stale_carrier_answer",
  // Cash-on-delivery discovery reasons of checkout (docs/api/orders.md, ADR 0063 §7): states of a payment method, not
  // problem answers. `store_pickup`, `carrier_no_cod` and `currency_not_supported` are also real shipping-method rules.
  "cod_amount_limit",
  "backorder_lines",
  // Store checkout only, even when sent as a placement refusal. No admin operation can receive this rule.
  "cod_profile_missing",
  "no_shipping_method",
  "shipping_not_cod",
  // Store cart and checkout only (ADR 0072, docs/api/orders.md step 3a): no admin operation receives this rule or field code.
  "quantity_limit",
]);

function documentedWords(): Set<string> {
  const words = new Set<string>();
  for (const file of ADMIN_DOCS) {
    const text = readFileSync(resolve(docsRoot, file), "utf8");
    for (const match of text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)) {
      words.add(match[1] as string);
    }
  }
  return words;
}

const allKeys = (descriptors: MessageDescriptor[]) => descriptors.map((entry) => entry.key);

describe("problem code map", () => {
  it("lists exactly the API's problem codes (ProblemDetailsDoc.code), so a new code needs a decision here", () => {
    expect([...KNOWN_PROBLEM_CODES].sort()).toEqual([...apiProblemCodes].sort());
  });

  it("covers every code, rule and field error code the admin pages document", () => {
    const words = documentedWords();
    expect(words.size).toBeGreaterThan(80);
    const known = new Set<string>([
      ...KNOWN_PROBLEM_CODES,
      ...KNOWN_REASON_CODES,
      ...ORDER_AREA_REASON_CODES,
    ]);
    const missing = [...words].filter((word) => !known.has(word) && !NOT_ERROR_CODES.has(word));
    expect(missing).toEqual([]);
  });

  it("keeps the list of words that are not codes current (each still appears in the pages)", () => {
    const words = documentedWords();
    expect([...NOT_ERROR_CODES].filter((word) => !words.has(word))).toEqual([]);
  });

  it("has an eager message in every locale for every code, reason and transport error not of the orders area", () => {
    const lazyArea = new Set<string>([...SHIPPING_AREA_REASON_CODES, ...PRODUCT_AREA_REASON_CODES]);
    const keys = [
      ...KNOWN_PROBLEM_CODES.map((code) => describeProblem(400, { code }).key),
      ...KNOWN_REASON_CODES.filter((code) => !lazyArea.has(code)).map(
        (code) => describeFieldError(code).key,
      ),
      ...allKeys([
        describeFailure({ kind: "network" }),
        describeFailure({ kind: "timeout" }),
        describeFailure({ kind: "invalidResponse" }),
        describeProblem(413, { code: "validation_failed" }),
        describeProblem(400, { code: "brand_new_code" }),
      ]),
      "errors.reference",
    ];
    expect(keys.length).toBeGreaterThan(100);
    for (const locale of locales) {
      const messages = eagerMessages[locale];
      for (const key of keys) expect(messages[key], `${locale} ${key}`).toBeTruthy();
    }
  });

  // Kept out of the entry chunk, list and messages (`areas/orders/order-reasons.ts`); the orders-area describers resolve
  // a rule violation and a field error to the same key, the shell's own map reads the code as an unknown one.
  it("has the message of every orders-area reason in the lazy orders file of every locale, and not in the eager files", async () => {
    const shellCodes: readonly string[] = KNOWN_REASON_CODES;
    expect(ORDER_AREA_REASON_CODES.filter((code) => shellCodes.includes(code))).toEqual([]);
    for (const locale of locales) {
      const orders = await LAZY_FILE_LOADERS.orders[locale]();
      for (const code of ORDER_AREA_REASON_CODES) {
        const key = `errors.reason.${code}`;
        expect(describeOrderAreaFieldError(code)).toEqual({ key });
        expect(describeOrderAreaProblem(409, { code: "rule_violation", rule: code })).toEqual({
          key,
        });
        expect(describeFieldError(code)).toEqual({ key: "errors.generic", code });
        expect(orders[key], `${locale} ${key}`).toBeTruthy();
        expect(eagerMessages[locale][key], `${locale} ${key} is eager`).toBeUndefined();
      }
    }
  });
});

describe("shipping-area reasons", () => {
  it("has the message of every shipping-area reason in the lazy shipping file of every locale, and not in the eager files", async () => {
    expect(SHIPPING_AREA_REASON_CODES.every((code) => KNOWN_REASON_CODES.includes(code))).toBe(
      true,
    );
    for (const locale of locales) {
      const shipping = await LAZY_FILE_LOADERS.shipping[locale]();
      for (const code of SHIPPING_AREA_REASON_CODES) {
        const key = describeFieldError(code).key;
        expect(describeProblem(409, { code: "rule_violation", rule: code })).toEqual({ key });
        expect(shipping[key], `${locale} ${key}`).toBeTruthy();
        expect(eagerMessages[locale][key], `${locale} ${key} is eager`).toBeUndefined();
      }
    }
  });
});

describe("product-area reasons", () => {
  it("has the message of every product-area reason in the lazy products file of every locale, and not in the eager files", async () => {
    expect(PRODUCT_AREA_REASON_CODES.every((code) => KNOWN_REASON_CODES.includes(code))).toBe(true);
    for (const locale of locales) {
      const products = await LAZY_FILE_LOADERS.products[locale]();
      for (const code of PRODUCT_AREA_REASON_CODES) {
        const key = describeFieldError(code).key;
        expect(describeProblem(409, { code: "rule_violation", rule: code })).toEqual({ key });
        expect(products[key], `${locale} ${key}`).toBeTruthy();
        expect(eagerMessages[locale][key], `${locale} ${key} is eager`).toBeUndefined();
      }
    }
  });
});

describe("describeProblem", () => {
  it("reuses existing eager messages for reasons that read the same as a code or another reason", () => {
    for (const [rule, key] of [
      ["payment_method_required", "errors.reason.required"],
      ["payment_method_unavailable", "errors.code.payment_provider_unavailable"],
      ["invalid_transition", "errors.code.invalid_transition"],
    ] as const) {
      expect(describeProblem(409, { code: "rule_violation", rule })).toEqual({ key });
      expect(describeFieldError(rule)).toEqual({ key });
    }
  });

  it("maps a known code to its message and a known rule of a rule_violation to the rule's message", () => {
    expect(describeProblem(404, { code: "not_found" })).toEqual({ key: "errors.code.not_found" });
    expect(describeProblem(409, { code: "rule_violation", rule: "has_stock_history" })).toEqual({
      key: "errors.reason.has_stock_history",
    });
    expect(describeProblem(409, { code: "invalid_transition", rule: "draft_to_archived" })).toEqual(
      {
        key: "errors.code.invalid_transition",
      },
    );
  });

  it("shows the generic message and the code in small print for an unknown code", () => {
    expect(describeProblem(400, { code: "brand_new_code" })).toEqual({
      key: "errors.generic",
      code: "brand_new_code",
    });
  });

  it("shows the code's message and the rule in small print for an unknown rule", () => {
    expect(describeProblem(409, { code: "rule_violation", rule: "brand_new_rule" })).toEqual({
      key: "errors.code.rule_violation",
      code: "brand_new_rule",
    });
  });

  it("gives a 413 (body too large) its own message whatever the code", () => {
    expect(describeProblem(413, { code: "validation_failed" })).toEqual({
      key: "errors.payloadTooLarge",
    });
  });

  it("never shows the API's English detail", () => {
    const t = createTranslator(eagerMessages.en, "en");
    const problem = { code: "conflict", detail: "SECRET-DETAIL-FROM-API" };
    const descriptor = describeProblem(409, problem);
    expect(t(descriptor.key)).not.toContain("SECRET");
    expect(JSON.stringify(descriptor)).not.toContain("SECRET");
  });
});

describe("describeFieldError and describeFailure", () => {
  it("maps a known field error code and falls back with the code for an unknown one", () => {
    expect(describeFieldError("too_short")).toEqual({ key: "errors.reason.too_short" });
    expect(describeFieldError("brand_new_field_code")).toEqual({
      key: "errors.generic",
      code: "brand_new_field_code",
    });
  });

  it("describes thrown client errors and problems", () => {
    expect(describeFailure({ kind: "network" })).toEqual({ key: "errors.network" });
    expect(describeFailure({ kind: "timeout" })).toEqual({ key: "errors.timeout" });
    expect(describeFailure({ kind: "invalidResponse" })).toEqual({ key: "errors.invalidResponse" });
    expect(
      describeFailure({
        kind: "problem",
        status: 409,
        retryAfter: null,
        problem: {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          code: "in_use",
          detail: "x",
        },
      }),
    ).toEqual({ key: "errors.code.in_use" });
  });
});
