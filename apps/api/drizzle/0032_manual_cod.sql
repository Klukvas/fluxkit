ALTER TABLE "public"."shipment" ALTER COLUMN "declared_value_amount" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."shipment" ALTER COLUMN "weight_grams" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."shipment" ALTER COLUMN "length_mm" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."shipment" ALTER COLUMN "width_mm" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."shipment" ALTER COLUMN "height_mm" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."sales_order" ADD COLUMN "cod_collection" text;--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD COLUMN "origin" text DEFAULT 'api' NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."shipping_method" ADD COLUMN "cod_mode" text DEFAULT 'carrier' NOT NULL;--> statement-breakpoint
-- Orders placed before this migration all use carrier collection.
UPDATE "public"."sales_order" SET "cod_collection" = 'carrier' WHERE "payment_method" = 'cod';--> statement-breakpoint
ALTER TABLE "public"."sales_order" ADD CONSTRAINT "sales_order_cod_collection_check" CHECK ("sales_order"."cod_collection" IN ('carrier', 'manual'));--> statement-breakpoint
ALTER TABLE "public"."sales_order" ADD CONSTRAINT "sales_order_cod_collection_method_check" CHECK (("sales_order"."payment_method" IS NOT DISTINCT FROM 'cod') = ("sales_order"."cod_collection" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD CONSTRAINT "shipment_origin_check" CHECK ("shipment"."origin" IN ('api', 'manual'));--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD CONSTRAINT "shipment_manual_origin_check" CHECK ("shipment"."origin" = 'api' OR ("shipment"."cod_amount" IS NOT NULL AND "shipment"."operation" IS NULL AND "shipment"."provider_ref" IS NULL));--> statement-breakpoint
ALTER TABLE "public"."shipment" ADD CONSTRAINT "shipment_api_parcel_check" CHECK ("shipment"."origin" = 'manual' OR ("shipment"."weight_grams" IS NOT NULL AND "shipment"."length_mm" IS NOT NULL AND "shipment"."width_mm" IS NOT NULL AND "shipment"."height_mm" IS NOT NULL AND "shipment"."declared_value_amount" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "public"."shipping_method" ADD CONSTRAINT "shipping_method_cod_mode_check" CHECK ("shipping_method"."cod_mode" IN ('carrier', 'manual'));
