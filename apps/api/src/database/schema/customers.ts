import type { SavedAddressPlace, SavedPickupPoint } from "@fluxkit/core";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Customer accounts and their sessions (docs/plans/2026-10-17-cart-and-orders.md, ADR 0016). A separate principal from
 * `admin_user`: no link between the two tables. Same naming conventions as `admin-auth.ts`. Personal data is limited to
 * email, optional names and an optional phone; sessions store no IP address and no user agent.
 *
 * The limits mirror packages/core: EMAIL_MAX_LENGTH (auth/email), CONTACT_LIMITS (orders/contact). The spec compares them.
 */

const EMAIL_MAX_LENGTH = 254;
const NAME_MAX_LENGTH = 100;
// `+` is optional, then 7 to 15 digits (CONTACT_LIMITS.phoneMinDigits / phoneMaxDigits): the form `normalizePhone` stores.
const PHONE_PATTERN = "^\\+?[0-9]{7,15}$";
const SHA256_HEX_PATTERN = "^[0-9a-f]{64}$";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const customer = pgTable(
  "customer",
  {
    id: id(),
    // Stored normalized (enforced by the CHECK), so the plain unique constraint is a case-insensitive uniqueness.
    email: text("email").notNull(),
    // Self-describing scrypt string, like admin_user.password_hash.
    passwordHash: text("password_hash").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    phone: text("phone"),
    isActive: boolean("is_active").notNull().default(true),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    // Older releases verified by token alone. Only session-bound verification writes this marker (ADR 0070).
    emailConfirmedInSessionAt: timestamp("email_confirmed_in_session_at", { withTimezone: true }),
    failedLoginCount: integer("failed_login_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("customer_email_key").on(t.email),
    check(
      "customer_email_check",
      sql`${t.email} = lower(btrim(${t.email})) AND char_length(${t.email}) BETWEEN 3 AND ${sql.raw(`${EMAIL_MAX_LENGTH}`)}`,
    ),
    check("customer_password_hash_check", sql`${t.passwordHash} <> ''`),
    check(
      "customer_first_name_check",
      sql`char_length(${t.firstName}) BETWEEN 1 AND ${sql.raw(`${NAME_MAX_LENGTH}`)}`,
    ),
    check(
      "customer_last_name_check",
      sql`char_length(${t.lastName}) BETWEEN 1 AND ${sql.raw(`${NAME_MAX_LENGTH}`)}`,
    ),
    check(
      "customer_phone_check",
      sql`${t.phone} IS NULL OR ${t.phone} ~ ${sql.raw(`'${PHONE_PATTERN}'`)}`,
    ),
    check("customer_failed_login_count_check", sql`${t.failedLoginCount} >= 0`),
    check(
      "customer_email_confirmed_in_session_check",
      sql`${t.emailConfirmedInSessionAt} IS NULL OR ${t.emailVerifiedAt} IS NOT NULL`,
    ),
  ],
);

export const customerSession = pgTable(
  "customer_session",
  {
    id: id(),
    customerId: uuid("customer_id").notNull(),
    // SHA-256 (hex) of the random session token; the raw token exists only in the cookie.
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "customer_session_customer_id_fkey",
      columns: [t.customerId],
      foreignColumns: [customer.id],
    }).onDelete("cascade"),
    unique("customer_session_token_hash_key").on(t.tokenHash),
    check(
      "customer_session_token_hash_check",
      sql`${t.tokenHash} ~ ${sql.raw(`'${SHA256_HEX_PATTERN}'`)}`,
    ),
    check("customer_session_expires_at_check", sql`${t.expiresAt} > ${t.createdAt}`),
    index("customer_session_customer_id_idx").on(t.customerId),
    index("customer_session_expires_at_idx").on(t.expiresAt),
  ],
);

// Keep the migration self-contained, mirroring core's SHIPPING_PROVIDER_CODE_PATTERN.
const ADDRESS_PROVIDER_PATTERN = "^[a-z][a-z0-9_]{0,63}$";

export const customerAddress = pgTable(
  "customer_address",
  {
    id: id(),
    customerId: uuid("customer_id").notNull(),
    kind: text("kind").$type<"address" | "pickup_point">().notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    dedupKey: text("dedup_key").notNull(),
    address: jsonb("address").$type<SavedAddressPlace>(),
    providerCode: text("provider_code"),
    pickupPoint: jsonb("pickup_point").$type<SavedPickupPoint>(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: "customer_address_customer_id_fkey",
      columns: [t.customerId],
      foreignColumns: [customer.id],
    }).onDelete("cascade"),
    uniqueIndex("customer_address_customer_dedup_key").on(t.customerId, t.dedupKey),
    uniqueIndex("customer_address_one_default")
      .on(t.customerId)
      .where(sql`${t.isDefault}`),
    check("customer_address_kind_check", sql`${t.kind} IN ('address', 'pickup_point')`),
    check(
      "customer_address_dedup_key_check",
      sql`${t.dedupKey} ~ ${sql.raw(`'${SHA256_HEX_PATTERN}'`)}`,
    ),
    check(
      "customer_address_provider_code_check",
      sql`${t.providerCode} IS NULL OR ${t.providerCode} ~ ${sql.raw(`'${ADDRESS_PROVIDER_PATTERN}'`)}`,
    ),
    // CHECK accepts SQL NULL unless tested explicitly: missing JSON keys must fail too.
    check(
      "customer_address_payload_check",
      sql`((
      ${t.kind} = 'address' AND ${t.providerCode} IS NULL AND ${t.pickupPoint} IS NULL
      AND jsonb_typeof(${t.address}) = 'object'
      AND jsonb_typeof(${t.address}->'countryCode') = 'string'
      AND jsonb_typeof(${t.address}->'city') = 'string'
      AND jsonb_typeof(${t.address}->'line1') = 'string'
    ) OR (
      ${t.kind} = 'pickup_point' AND ${t.address} IS NULL AND ${t.providerCode} IS NOT NULL
      AND jsonb_typeof(${t.pickupPoint}) = 'object'
      AND jsonb_typeof(${t.pickupPoint}->'providerRef') = 'string'
      AND jsonb_typeof(${t.pickupPoint}->'cityRef') = 'string'
      AND jsonb_typeof(${t.pickupPoint}->'cityName') = 'string'
      AND jsonb_typeof(${t.pickupPoint}->'description') = 'string'
    )) IS TRUE`,
    ),
  ],
);
