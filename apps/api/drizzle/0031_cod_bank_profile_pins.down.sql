BEGIN;

-- Take both locks in writer order before checking; a new pin must not race the rollback.
LOCK TABLE public.sales_order IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.shipment IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sales_order WHERE cod_bank_profile_version_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.shipment WHERE cod_bank_profile_version_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Migration 0031 rollback refused: COD bank profile pins exist';
  END IF;
END;
$$;

DROP TRIGGER shipment_cod_bank_pin_guard ON public.shipment;
DROP TRIGGER sales_order_cod_bank_pin_guard ON public.sales_order;
DROP FUNCTION public.shipment_cod_bank_pin_guard();
DROP FUNCTION public.sales_order_cod_bank_pin_guard();

ALTER TABLE public.shipment DROP CONSTRAINT shipment_cod_bank_profile_pin_check,
  DROP CONSTRAINT shipment_cod_bank_profile_version_id_fkey;
ALTER TABLE public.sales_order DROP CONSTRAINT sales_order_cod_bank_profile_pin_check,
  DROP CONSTRAINT sales_order_cod_bank_profile_version_id_fkey;
DROP INDEX public.shipment_cod_bank_profile_version_id_idx;
DROP INDEX public.sales_order_cod_bank_profile_version_id_idx;
ALTER TABLE public.shipment DROP COLUMN cod_bank_profile_version_id;
ALTER TABLE public.sales_order DROP COLUMN cod_bank_profile_version_id;

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796173007028;

COMMIT;
