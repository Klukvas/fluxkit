BEGIN;

-- Take the lock before checking so an owner save cannot race the rollback.
LOCK TABLE public.cod_bank_profile_version IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.cod_bank_profile_version) THEN
    RAISE EXCEPTION 'Migration 0030 rollback refused: COD bank profile versions exist';
  END IF;
END;
$$;

DROP TABLE public.cod_bank_profile_version;
DROP FUNCTION public.cod_bank_profile_version_immutable();
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796141856489;

COMMIT;
