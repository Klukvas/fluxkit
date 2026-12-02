-- Refuse to discard manual COD records. Lock the tables before inspecting them so a writer cannot race the rollback.
BEGIN;
LOCK TABLE public.sales_order, public.shipment, public.shipping_method IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  method_count bigint;
  order_count bigint;
  shipment_count bigint;
BEGIN
  SELECT count(*) INTO method_count FROM public.shipping_method WHERE cod_mode = 'manual';
  SELECT count(*) INTO order_count FROM public.sales_order WHERE cod_collection = 'manual';
  SELECT count(*) INTO shipment_count FROM public.shipment WHERE origin = 'manual';
  IF method_count > 0 OR order_count > 0 OR shipment_count > 0 THEN
    RAISE EXCEPTION 'Cannot remove manual COD while manual rows exist: shipping_method=%, sales_order=%, shipment=%',
      method_count, order_count, shipment_count;
  END IF;
END $$;
ALTER TABLE public.sales_order DROP CONSTRAINT sales_order_cod_collection_method_check;
ALTER TABLE public.sales_order DROP CONSTRAINT sales_order_cod_collection_check;
ALTER TABLE public.sales_order DROP COLUMN cod_collection;
ALTER TABLE public.shipment DROP CONSTRAINT shipment_manual_origin_check;
ALTER TABLE public.shipment DROP CONSTRAINT shipment_api_parcel_check;
ALTER TABLE public.shipment DROP CONSTRAINT shipment_origin_check;
ALTER TABLE public.shipment DROP COLUMN origin;
ALTER TABLE public.shipment
  ALTER COLUMN declared_value_amount SET NOT NULL,
  ALTER COLUMN weight_grams SET NOT NULL,
  ALTER COLUMN length_mm SET NOT NULL,
  ALTER COLUMN width_mm SET NOT NULL,
  ALTER COLUMN height_mm SET NOT NULL;
ALTER TABLE public.shipping_method DROP CONSTRAINT shipping_method_cod_mode_check;
ALTER TABLE public.shipping_method DROP COLUMN cod_mode;
-- "when" of this entry in meta/_journal.json.
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796223285312;
COMMIT;
