-- Drop the per-variant order limit (ADR 0072). Carts and orders keep their quantities: they never depended on it.
BEGIN;
ALTER TABLE public.variant
  DROP CONSTRAINT variant_max_order_quantity_check,
  DROP COLUMN max_order_quantity;
-- "when" of this entry in meta/_journal.json.
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796738663065;
COMMIT;
