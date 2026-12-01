-- Hand-written rollback for 0029_cash_on_delivery (drizzle-kit does not generate down migrations).
-- Refuses to discard cash-on-delivery state (ADR 0063 §10): while any COD fact exists it raises and changes nothing. A
-- dispatched, settled or closed COD order, a payout line, an attention item (open or resolved), a held reservation, an
-- open carrier operation claim, a COD amount on a shipment, an operator's shipment reason or a COD-enabled shipping method
-- would each lose meaning without the columns, tables or status this migration adds. Only a database that never used
-- COD can go down. The status/timestamp CHECKs go with the rest; the legacy rows they guard stay as they are.
-- One transaction, so `psql -f` stops at the refusal instead of running the drops after it.
-- Also removes the bookkeeping row, otherwise the migrator would think this migration is still applied.
-- The created_at value is "when" of this entry in meta/_journal.json.
BEGIN;
LOCK TABLE sales_order, order_status_change, reservation, shipment, shipment_status_change, shipping_method, cod_payout,
  cod_attention IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales_order WHERE status = 'fulfilled_unpaid')
    OR EXISTS (
      SELECT 1 FROM order_status_change
      WHERE from_status = 'fulfilled_unpaid' OR to_status = 'fulfilled_unpaid'
    ) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a fulfilled_unpaid order or journal row exists';
  END IF;
  IF EXISTS (SELECT 1 FROM cod_payout) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while COD payout lines exist';
  END IF;
  IF EXISTS (SELECT 1 FROM cod_attention) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while COD attention items exist';
  END IF;
  IF EXISTS (SELECT 1 FROM sales_order WHERE cod_shipment_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while an order pins a COD shipment';
  END IF;
  IF EXISTS (
    SELECT 1 FROM sales_order
    WHERE cod_closure_disposition IS NOT NULL OR cod_closure_evidence IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a COD closure disposition or evidence is stored';
  END IF;
  IF EXISTS (SELECT 1 FROM reservation WHERE expiry_held) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a reservation is held';
  END IF;
  IF EXISTS (
    SELECT 1 FROM shipment
    WHERE operation IS NOT NULL OR operation_token IS NOT NULL OR operation_claimed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a shipment operation claim is open';
  END IF;
  IF EXISTS (
    SELECT 1 FROM shipment WHERE cod_amount IS NOT NULL OR cod_confirmed_amount IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a shipment has a COD amount';
  END IF;
  IF EXISTS (SELECT 1 FROM shipment_status_change WHERE reason IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a shipment journal reason is stored';
  END IF;
  IF EXISTS (SELECT 1 FROM shipping_method WHERE cod_enabled) THEN
    RAISE EXCEPTION 'Cannot remove cash on delivery while a shipping method has COD enabled';
  END IF;
END $$;
-- Dropping the table drops its three triggers; the order-side trigger goes by name. None of them holds data.
DROP TRIGGER sales_order_cod_payout_pinned ON sales_order;
DROP FUNCTION sales_order_cod_payout_pinned();
DROP TABLE cod_payout;
DROP FUNCTION cod_payout_immutable();
DROP FUNCTION cod_payout_requires_cod_order();
DROP TABLE cod_attention;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_shipment_id_fkey;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_status_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_closure_evidence_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_closure_unpaid_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_closure_state_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_closure_disposition_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_shipment_method_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_paid_status_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_fulfilled_unpaid_paid_at_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_cod_shipment_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_fulfilled_at_check;
ALTER TABLE sales_order DROP CONSTRAINT sales_order_paid_at_check;
ALTER TABLE sales_order DROP COLUMN cod_closure_evidence;
ALTER TABLE sales_order DROP COLUMN cod_closure_disposition;
ALTER TABLE sales_order DROP COLUMN cod_shipment_id;
-- Exactly as 0004 created them.
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_status_check" CHECK ("sales_order"."status" IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'expired'));
ALTER TABLE order_status_change DROP CONSTRAINT order_status_change_from_status_check;
ALTER TABLE order_status_change DROP CONSTRAINT order_status_change_to_status_check;
ALTER TABLE "order_status_change" ADD CONSTRAINT "order_status_change_from_status_check" CHECK ("order_status_change"."from_status" IS NULL OR "order_status_change"."from_status" IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'expired'));
ALTER TABLE "order_status_change" ADD CONSTRAINT "order_status_change_to_status_check" CHECK ("order_status_change"."to_status" IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'expired'));
ALTER TABLE shipment DROP CONSTRAINT shipment_order_id_id_key;
DROP INDEX shipment_operation_claimed_at_idx;
-- Exactly as 0006 created it (it reads cod_amount, so it goes before that column; no COD shipment is left, see above).
DROP INDEX shipment_order_id_active_key;
CREATE UNIQUE INDEX "shipment_order_id_active_key" ON "shipment" USING btree ("order_id") WHERE "shipment"."status" NOT IN ('cancelled', 'failed');
ALTER TABLE shipment DROP CONSTRAINT shipment_cod_confirmed_amount_check;
ALTER TABLE shipment DROP CONSTRAINT shipment_cod_amount_check;
ALTER TABLE shipment DROP CONSTRAINT shipment_operation_cod_check;
ALTER TABLE shipment DROP CONSTRAINT shipment_operation_claim_check;
ALTER TABLE shipment DROP CONSTRAINT shipment_operation_check;
ALTER TABLE shipment DROP COLUMN cod_confirmed_currency;
ALTER TABLE shipment DROP COLUMN cod_confirmed_amount;
ALTER TABLE shipment DROP COLUMN cod_currency;
ALTER TABLE shipment DROP COLUMN cod_amount;
ALTER TABLE shipment DROP COLUMN operation_claimed_at;
ALTER TABLE shipment DROP COLUMN operation_token;
ALTER TABLE shipment DROP COLUMN operation;
ALTER TABLE shipment_status_change DROP CONSTRAINT shipment_status_change_reason_check;
ALTER TABLE shipment_status_change DROP COLUMN reason;
ALTER TABLE reservation DROP CONSTRAINT reservation_expiry_held_check;
ALTER TABLE reservation DROP COLUMN expiry_held;
ALTER TABLE shipping_method DROP CONSTRAINT shipping_method_cod_enabled_check;
ALTER TABLE shipping_method DROP COLUMN cod_enabled;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796073922396;
COMMIT;
