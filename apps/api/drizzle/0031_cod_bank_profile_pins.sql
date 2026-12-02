ALTER TABLE "public"."sales_order" ADD COLUMN "cod_bank_profile_version_id" uuid;--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD COLUMN "cod_bank_profile_version_id" uuid;--> statement-breakpoint
ALTER TABLE "public"."sales_order" ADD CONSTRAINT "sales_order_cod_bank_profile_version_id_fkey" FOREIGN KEY ("cod_bank_profile_version_id") REFERENCES "public"."cod_bank_profile_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD CONSTRAINT "shipment_cod_bank_profile_version_id_fkey" FOREIGN KEY ("cod_bank_profile_version_id") REFERENCES "public"."cod_bank_profile_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_order_cod_bank_profile_version_id_idx" ON "public"."sales_order" USING btree ("cod_bank_profile_version_id");--> statement-breakpoint
CREATE INDEX "shipment_cod_bank_profile_version_id_idx" ON "public"."shipment" USING btree ("cod_bank_profile_version_id");--> statement-breakpoint
ALTER TABLE "public"."sales_order" ADD CONSTRAINT "sales_order_cod_bank_profile_pin_check" CHECK ("sales_order"."cod_bank_profile_version_id" IS NULL OR "sales_order"."payment_method" IS NOT DISTINCT FROM 'cod');--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD CONSTRAINT "shipment_cod_bank_profile_pin_check" CHECK ("shipment"."cod_bank_profile_version_id" IS NULL OR "shipment"."cod_amount" IS NOT NULL);--> statement-breakpoint

-- The version is chosen at order insert and must never follow a later owner edit.
CREATE FUNCTION public.sales_order_cod_bank_pin_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cod_bank_profile_version_id IS DISTINCT FROM OLD.cod_bank_profile_version_id THEN
    RAISE EXCEPTION 'Order COD bank profile pin is immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sales_order_cod_bank_pin_guard
BEFORE UPDATE OF cod_bank_profile_version_id ON public.sales_order
FOR EACH ROW EXECUTE FUNCTION public.sales_order_cod_bank_pin_guard();
--> statement-breakpoint

CREATE FUNCTION public.shipment_cod_bank_pin_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  order_pin uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.cod_bank_profile_version_id IS DISTINCT FROM OLD.cod_bank_profile_version_id THEN
      RAISE EXCEPTION 'Shipment COD bank profile pin is immutable';
    END IF;
    IF OLD.cod_bank_profile_version_id IS NOT NULL AND
       (NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.provider_code IS DISTINCT FROM OLD.provider_code) THEN
      RAISE EXCEPTION 'Pinned COD shipment cannot change order or carrier';
    END IF;
  END IF;

  -- Both pins and the profile identity are immutable. Existing foreign keys protect row existence.
  SELECT o.cod_bank_profile_version_id INTO order_pin FROM public.sales_order AS o WHERE o.id = NEW.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment order is missing' USING ERRCODE = '23503', CONSTRAINT = 'shipment_order_id_fkey';
  END IF;
  IF NEW.cod_bank_profile_version_id IS DISTINCT FROM order_pin THEN
    RAISE EXCEPTION 'Shipment COD bank profile pin does not match order';
  END IF;
  IF order_pin IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cod_bank_profile_version AS p WHERE p.id = order_pin AND p.provider_code = NEW.provider_code
  ) THEN
    RAISE EXCEPTION 'Shipment COD bank profile does not match carrier';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER shipment_cod_bank_pin_guard
BEFORE INSERT OR UPDATE OF order_id, provider_code, cod_bank_profile_version_id ON public.shipment
FOR EACH ROW EXECUTE FUNCTION public.shipment_cod_bank_pin_guard();
