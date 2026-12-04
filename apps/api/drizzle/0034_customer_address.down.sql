BEGIN;

-- Take the lock before checking so an address save cannot race the rollback.
LOCK TABLE public.customer_address IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.customer_address) THEN
    RAISE EXCEPTION 'Migration 0034 rollback refused: saved customer addresses exist';
  END IF;
END;
$$;

DROP TABLE public.customer_address;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796296671070;

COMMIT;
