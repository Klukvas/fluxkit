CREATE TABLE "order_discount" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"adjustment_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"code" text NOT NULL,
	"type" text NOT NULL,
	"currency" text NOT NULL,
	"basis_points" integer,
	"configured_amount" bigint,
	"merchandise_amount" bigint NOT NULL,
	"shipping_amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_discount_order_id_key" UNIQUE("order_id"),
	CONSTRAINT "order_discount_adjustment_id_key" UNIQUE("adjustment_id"),
	CONSTRAINT "order_discount_source_check" CHECK ("order_discount"."source" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "order_discount_revision_check" CHECK ("order_discount"."revision" > 0),
	CONSTRAINT "order_discount_code_check" CHECK ("order_discount"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
	CONSTRAINT "order_discount_type_check" CHECK ("order_discount"."type" IN ('percentage', 'fixed', 'free_shipping')),
	CONSTRAINT "order_discount_currency_check" CHECK ("order_discount"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "order_discount_merchandise_amount_check" CHECK ("order_discount"."merchandise_amount" >= 0 AND "order_discount"."merchandise_amount" <= 1000000000000),
	CONSTRAINT "order_discount_shipping_amount_check" CHECK ("order_discount"."shipping_amount" >= 0 AND "order_discount"."shipping_amount" <= 1000000000000),
	CONSTRAINT "order_discount_total_check" CHECK ("order_discount"."merchandise_amount" + "order_discount"."shipping_amount" BETWEEN 1 AND 1000000000000),
	CONSTRAINT "order_discount_type_parameters_check" CHECK (("order_discount"."type" = 'percentage' AND "order_discount"."basis_points" IS NOT NULL AND "order_discount"."basis_points" BETWEEN 1 AND 10000 AND "order_discount"."configured_amount" IS NULL AND "order_discount"."merchandise_amount" > 0 AND "order_discount"."shipping_amount" = 0)
        OR ("order_discount"."type" = 'fixed' AND "order_discount"."basis_points" IS NULL AND "order_discount"."configured_amount" IS NOT NULL AND "order_discount"."configured_amount" BETWEEN 1 AND 1000000000000 AND "order_discount"."merchandise_amount" BETWEEN 1 AND "order_discount"."configured_amount" AND "order_discount"."shipping_amount" = 0)
        OR ("order_discount"."type" = 'free_shipping' AND "order_discount"."basis_points" IS NULL AND "order_discount"."configured_amount" IS NULL AND "order_discount"."merchandise_amount" = 0 AND "order_discount"."shipping_amount" > 0))
);
--> statement-breakpoint
ALTER TABLE "cart" ADD COLUMN "discount_selection" jsonb;--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "discount_amount" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_shipping" ADD COLUMN "discount_amount" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Moved above the foreign keys by hand: the composite foreign key below needs this unique key to exist.
ALTER TABLE "order_adjustment" ADD CONSTRAINT "order_adjustment_order_id_id_key" UNIQUE("order_id","id");--> statement-breakpoint
-- The unique key's index leads with order_id, so it serves every lookup the plain order_id index of 0004 served.
DROP INDEX "order_adjustment_order_id_idx";--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_order_id_adjustment_id_fkey" FOREIGN KEY ("order_id","adjustment_id") REFERENCES "public"."order_adjustment"("order_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_discount_source_source_id_order_id_idx" ON "order_discount" USING btree ("source","source_id","order_id");--> statement-breakpoint
CREATE INDEX "order_discount_source_created_at_id_idx" ON "order_discount" USING btree ("source","created_at","id");--> statement-breakpoint
ALTER TABLE "cart" ADD CONSTRAINT "cart_discount_selection_check" CHECK ("cart"."discount_selection" IS NULL OR CASE WHEN jsonb_typeof("cart"."discount_selection") = 'object' THEN coalesce(("cart"."discount_selection" - 'v' - 'source' - 'code') = '{}'::jsonb AND jsonb_typeof("cart"."discount_selection" -> 'v') = 'number' AND ("cart"."discount_selection" ->> 'v') = '1' AND jsonb_typeof("cart"."discount_selection" -> 'source') = 'string' AND ("cart"."discount_selection" ->> 'source') ~ '^[a-z][a-z0-9_]{0,63}$' AND jsonb_typeof("cart"."discount_selection" -> 'code') = 'string' AND ("cart"."discount_selection" ->> 'code') ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$', false) ELSE false END);--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_discount_amount_check" CHECK ("order_item"."discount_amount" >= 0 AND "order_item"."discount_amount" <= greatest("order_item"."line_total", 0)) NOT VALID;--> statement-breakpoint
ALTER TABLE "order_item" VALIDATE CONSTRAINT "order_item_discount_amount_check";--> statement-breakpoint
ALTER TABLE "order_shipping" ADD CONSTRAINT "order_shipping_discount_amount_check" CHECK ("order_shipping"."discount_amount" >= 0 AND "order_shipping"."discount_amount" <= greatest("order_shipping"."amount", 0)) NOT VALID;--> statement-breakpoint
ALTER TABLE "order_shipping" VALIDATE CONSTRAINT "order_shipping_discount_amount_check";--> statement-breakpoint
-- Hand edits above: the two allocation CHECKs are added NOT VALID and validated in a second statement (the validation
-- takes a SHARE UPDATE EXCLUSIVE lock, not the ACCESS EXCLUSIVE one of a plain ADD CONSTRAINT, while it reads existing
-- rows), and the redundant order_adjustment_order_id_idx is dropped.
-- Hand-written part (drizzle-kit models no triggers). See docs/plans/2026-11-27-discounts.md section 7 and, for the
-- technique, migrations 0004 and 0011. No backfill: the new allocation columns default to 0 (an order placed before this
-- migration reports its allocation as unavailable), and no deferred trigger reconciles the tables: the API's single
-- snapshot writer does, inside the placement transaction.
-- order_discount is the immutable discount snapshot. Its order is RESTRICT and no other foreign key action reaches it,
-- so every UPDATE and DELETE is refused (SQLSTATE 23001, restrict_violation), whatever the trigger depth.
CREATE FUNCTION "order_discount_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'order_discount is immutable: % is not allowed', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "order_discount_immutable" BEFORE UPDATE OR DELETE ON "order_discount" FOR EACH ROW EXECUTE FUNCTION "order_discount_immutable"();--> statement-breakpoint
-- Row triggers do not fire on TRUNCATE: the statement-level guard of 0011 refuses it (also through TRUNCATE ... CASCADE).
CREATE TRIGGER "order_discount_no_truncate" BEFORE TRUNCATE ON "order_discount" FOR EACH STATEMENT EXECUTE FUNCTION "append_only_refuse_truncate"();
