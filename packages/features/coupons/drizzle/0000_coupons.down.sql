-- Hand-written rollback for 0000_coupons of the coupons feature (drizzle-kit does not generate down migrations). Run it by
-- hand before deleting the feature (packages/features/coupons/README.md, "Removing the feature"), and before any core down.
-- Every coupon definition is lost (codes, currencies, targets); core order history (order_discount snapshots, allocations,
-- adjustments) does not reference these tables and stays. Dropping the tables drops their indexes, checks and foreign keys.
-- Also removes the bookkeeping row of the feature's own migrations table; the created_at value is "when" of this entry in
-- meta/_journal.json.
DROP TABLE IF EXISTS "coupon_variant";
DROP TABLE IF EXISTS "coupon_product";
DROP TABLE IF EXISTS "coupon_category";
DROP TABLE IF EXISTS "coupon_currency";
DROP TABLE IF EXISTS "coupon";
DELETE FROM "drizzle"."__drizzle_migrations_feature_coupons" WHERE "created_at" = 1796069311423;
