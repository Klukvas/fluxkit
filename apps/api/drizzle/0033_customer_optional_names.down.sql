-- Do not invent personal data to satisfy the old NOT NULL constraints.
BEGIN;
LOCK TABLE public.customer IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.customer WHERE first_name IS NULL OR last_name IS NULL) THEN
    RAISE EXCEPTION 'Cannot restore required customer names while a name is NULL. Set both names or delete the affected customers before retrying.';
  END IF;
END $$;
ALTER TABLE public.customer
  ALTER COLUMN first_name SET NOT NULL,
  ALTER COLUMN last_name SET NOT NULL;
-- "when" of this entry in meta/_journal.json.
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796245405922;
COMMIT;
