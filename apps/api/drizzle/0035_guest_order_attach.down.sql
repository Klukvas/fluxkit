-- Restore the pre-attachment guest owner without rotating guest links.
BEGIN;
LOCK TABLE public.customer IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.sales_order IN SHARE ROW EXCLUSIVE MODE;
UPDATE public.sales_order SET customer_id = NULL WHERE customer_attached_at IS NOT NULL;
ALTER TABLE public.sales_order
  DROP CONSTRAINT sales_order_customer_or_token_check,
  ADD CONSTRAINT sales_order_customer_or_token_check CHECK (customer_id IS NULL OR access_token_hash IS NULL),
  DROP CONSTRAINT sales_order_customer_attached_at_check,
  DROP COLUMN customer_attached_at;
ALTER TABLE public.customer
  DROP CONSTRAINT customer_email_confirmed_in_session_check,
  DROP COLUMN email_confirmed_in_session_at;
-- "when" of this entry in meta/_journal.json.
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796298379055;
COMMIT;
