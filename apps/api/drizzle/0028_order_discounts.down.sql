-- Hand-written rollback for 0028_order_discounts (drizzle-kit does not generate down migrations).
-- Refuses to discard discount history: with any order_discount row, or any nonzero item or shipping allocation, it raises
-- and changes nothing (the snapshot is accounting evidence; plan 2026-11-27-discounts section 7). Only a database that
-- never placed a discounted order can go down. Cart selections are not evidence and go with their column.
-- One transaction, so `psql -f` stops at the refusal instead of running the drops after it.
-- Also removes the bookkeeping row, otherwise the migrator would think this migration is still applied.
-- The created_at value is "when" of this entry in meta/_journal.json.
BEGIN;
LOCK TABLE order_discount, order_item, order_shipping, order_adjustment, cart IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM order_discount) THEN
    RAISE EXCEPTION 'Cannot remove order discounts while discount snapshots exist';
  END IF;
  IF EXISTS (SELECT 1 FROM order_item WHERE discount_amount <> 0)
    OR EXISTS (SELECT 1 FROM order_shipping WHERE discount_amount <> 0) THEN
    RAISE EXCEPTION 'Cannot remove order discounts while nonzero discount allocations exist';
  END IF;
END $$;
DROP TABLE order_discount;
DROP FUNCTION order_discount_immutable();
-- Exactly as 0004 created it, before the unique key whose index replaced it goes.
CREATE INDEX "order_adjustment_order_id_idx" ON "order_adjustment" USING btree ("order_id");
ALTER TABLE order_adjustment DROP CONSTRAINT order_adjustment_order_id_id_key;
ALTER TABLE order_shipping DROP CONSTRAINT order_shipping_discount_amount_check;
ALTER TABLE order_shipping DROP COLUMN discount_amount;
ALTER TABLE order_item DROP CONSTRAINT order_item_discount_amount_check;
ALTER TABLE order_item DROP COLUMN discount_amount;
ALTER TABLE cart DROP CONSTRAINT cart_discount_selection_check;
ALTER TABLE cart DROP COLUMN discount_selection;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796067131733;
COMMIT;
