-- Refuse to discard durable payment intent. Only a clean, unused addition can be reversed.
BEGIN;
LOCK TABLE sales_order IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales_order WHERE payment_method IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot remove payment_method while stored payment intent exists';
  END IF;
END $$;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_payment_method_check;
ALTER TABLE sales_order DROP COLUMN payment_method;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1795885313639;
COMMIT;
