import { randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * TEST ONLY: raw rows of an order with a discount snapshot (migration 0028), written with plain SQL so the schema and
 * migration specs test the database alone. Every helper takes a client, so a spec can run them inside a transaction it
 * rolls back: an `order_discount` row can never be deleted (its order is RESTRICT and the row is immutable).
 */

type Queryable = Pick<pg.PoolClient, "query">;
type Values = Readonly<Record<string, unknown>>;

let numberSeed = 0;

/** A unique valid order number (`XXXX-XXXX`, Crockford base32 without I, L, O, U). */
function nextOrderNumber(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  numberSeed += 1;
  let value = Date.now() * 1000 + numberSeed + Math.floor(Math.random() * 1000);
  let text = "";
  for (let index = 0; index < 8; index += 1) {
    text += alphabet[value % 32];
    value = Math.floor(value / 32);
  }
  return `${text.slice(0, 4)}-${text.slice(4)}`;
}

async function insertRow(db: Queryable, table: string, values: Values): Promise<string> {
  const columns = Object.keys(values);
  const placeholders = columns.map((_, index) => `$${String(index + 1)}`);
  const result = await db.query<{ id: string }>(
    `insert into "${table}" (${columns.map((name) => `"${name}"`).join(", ")}) values (${placeholders.join(", ")}) returning *`,
    columns.map((name) => values[name]),
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error(`Test setup bug: no ${table} row returned`);
  return row.id;
}

/** An order with erased contact (no personal data needed), status `awaiting_payment` unless overridden. */
export async function insertOrderRow(db: Queryable, values: Values = {}): Promise<string> {
  const id = randomUUID();
  await insertRow(db, "sales_order", {
    id,
    number: nextOrderNumber(),
    status: "awaiting_payment",
    locale: "uk",
    currency: "UAH",
    subtotal_amount: 1000,
    shipping_total: 0,
    discount_total: 0,
    tax_total: 0,
    total_amount: 1000,
    contact_erased_at: new Date(),
    idempotency_key: randomUUID(),
    request_fingerprint: "a".repeat(64),
    expires_at: new Date(Date.now() + 3_600_000),
    ...values,
  });
  return id;
}

/** One line; `line_total` follows `unit_amount * quantity` unless given. */
export async function insertItemRow(
  db: Queryable,
  orderId: string,
  values: Values = {},
): Promise<string> {
  const unit = (values.unit_amount as number | undefined) ?? 500;
  const quantity = (values.quantity as number | undefined) ?? 2;
  return insertRow(db, "order_item", {
    order_id: orderId,
    position: 0,
    sku: "SKU-1",
    product_title: JSON.stringify({ uk: "Товар", en: "Product" }),
    option_values: JSON.stringify([]),
    unit_amount: unit,
    quantity,
    line_total: unit * quantity,
    currency: "UAH",
    requires_shipping: true,
    ...values,
  });
}

/** The shipping snapshot of an order (shop charge 100 unless overridden). Returns the order id (its primary key). */
export async function insertShippingRow(
  db: Queryable,
  orderId: string,
  values: Values = {},
): Promise<void> {
  const columns = {
    order_id: orderId,
    method_code: "courier",
    kind: "address",
    title: JSON.stringify({ uk: "Кур'єр", en: "Courier" }),
    amount: 100,
    currency: "UAH",
    payer: "shop_charge",
    ...values,
  };
  const names = Object.keys(columns);
  await db.query(
    `insert into "order_shipping" (${names.map((name) => `"${name}"`).join(", ")}) values (${names.map((_, index) => `$${String(index + 1)}`).join(", ")})`,
    names.map((name) => columns[name as keyof typeof columns]),
  );
}

/** A negative discount adjustment of `amount` (positive savings). */
export async function insertDiscountAdjustmentRow(
  db: Queryable,
  orderId: string,
  amount: number,
  values: Values = {},
): Promise<string> {
  return insertRow(db, "order_adjustment", {
    order_id: orderId,
    kind: "discount",
    code: "SPRING10",
    label: JSON.stringify({ uk: "Промокод", en: "Promo code" }),
    amount: -amount,
    included_in_price: false,
    source: "fixture",
    ...values,
  });
}

/** A percentage snapshot of 100 merchandise savings unless overridden. */
export async function insertOrderDiscountRow(
  db: Queryable,
  orderId: string,
  adjustmentId: string,
  values: Values = {},
): Promise<string> {
  return insertRow(db, "order_discount", {
    order_id: orderId,
    adjustment_id: adjustmentId,
    source: "fixture",
    source_id: randomUUID(),
    revision: 1,
    code: "SPRING10",
    type: "percentage",
    currency: "UAH",
    basis_points: 1000,
    configured_amount: null,
    merchandise_amount: 100,
    shipping_amount: 0,
    ...values,
  });
}

/** A full, reconciled discounted order: one line of 1000 with 100 off, header and adjustment agree. */
export async function insertDiscountedOrder(
  db: Queryable,
  options: {
    status?: string;
    paidAt?: Date | null;
    customerId?: string | null;
    sourceId?: string;
    source?: string;
    guestEmail?: string;
  } = {},
): Promise<{ orderId: string; adjustmentId: string; snapshotId: string }> {
  const orderId = await insertOrderRow(db, {
    status: options.status ?? "awaiting_payment",
    paid_at: options.paidAt ?? null,
    // A fulfilled order has its fulfilment time (CHECK sales_order_fulfilled_at_check, migration 0029).
    fulfilled_at: options.status === "fulfilled" ? (options.paidAt ?? new Date()) : null,
    customer_id: options.customerId ?? null,
    discount_total: -100,
    total_amount: 900,
    ...(options.guestEmail === undefined
      ? {}
      : {
          contact_erased_at: null,
          email: options.guestEmail,
          phone: "+380501234567",
          first_name: "Guest",
          last_name: "Customer",
          access_token_hash: randomUUID().replaceAll("-", "").repeat(2),
          access_expires_at: new Date(Date.now() + 3_600_000),
        }),
  });
  await insertItemRow(db, orderId, { discount_amount: 100 });
  const adjustmentId = await insertDiscountAdjustmentRow(db, orderId, 100, {
    source: options.source ?? "fixture",
  });
  const snapshotId = await insertOrderDiscountRow(db, orderId, adjustmentId, {
    source: options.source ?? "fixture",
    ...(options.sourceId === undefined ? {} : { source_id: options.sourceId }),
  });
  return { orderId, adjustmentId, snapshotId };
}

/** A customer to own orders (per-customer counts). */
export async function insertCustomerRow(
  db: Queryable,
  email = `discount-usage-${randomUUID()}@example.test`,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `insert into customer (email, password_hash, first_name, last_name, is_active)
     values ($1, 'scrypt$16$8$1$test$test', 'Test', 'Customer', true) returning id`,
    [email],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("Test setup bug: no customer row returned");
  return id;
}

/** A product with `count` variants (catalog rows only, no price or stock). Variant ids are returned sorted. */
export async function insertVariantRows(
  db: Queryable,
  count: number,
): Promise<{ productId: string; variantIds: string[] }> {
  const run = randomUUID().slice(0, 8);
  const type = await db.query<{ id: string }>(
    `insert into product_type (code, name) values ($1, '{"uk":"Тип"}') returning id`,
    [`discount_${run}`],
  );
  const product = await db.query<{ id: string }>(
    `insert into product (product_type_id, slug, title) values ($1, $2, '{"uk":"Товар"}') returning id`,
    [type.rows[0]?.id, `discount-${run}`],
  );
  const productId = product.rows[0]?.id;
  if (productId === undefined) throw new Error("Test setup bug: no product row returned");
  const variantIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const variant = await db.query<{ id: string }>(
      `insert into variant (product_id, sku, option_signature) values ($1, $2, $3) returning id`,
      [productId, `DISCOUNT-${run.toUpperCase()}-${String(index)}`, `n=${String(index)}`],
    );
    const id = variant.rows[0]?.id;
    if (id === undefined) throw new Error("Test setup bug: no variant row returned");
    variantIds.push(id);
  }
  return { productId, variantIds: variantIds.sort() };
}
