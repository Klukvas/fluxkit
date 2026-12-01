CREATE TABLE "coupon" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"type" text NOT NULL,
	"basis_points" integer,
	"scope" text NOT NULL,
	"allow_sale_items" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"total_limit" integer,
	"per_customer_limit" integer,
	"revision" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_code_key" UNIQUE("code"),
	CONSTRAINT "coupon_code_check" CHECK ("coupon"."code" ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
	CONSTRAINT "coupon_type_check" CHECK ("coupon"."type" IN ('percentage', 'fixed', 'free_shipping')),
	CONSTRAINT "coupon_scope_check" CHECK ("coupon"."scope" IN ('order', 'category', 'product', 'variant')),
	CONSTRAINT "coupon_basis_points_check" CHECK (("coupon"."type" = 'percentage' AND "coupon"."basis_points" IS NOT NULL AND "coupon"."basis_points" BETWEEN 1 AND 10000)
        OR ("coupon"."type" <> 'percentage' AND "coupon"."basis_points" IS NULL)),
	CONSTRAINT "coupon_free_shipping_scope_check" CHECK ("coupon"."type" <> 'free_shipping' OR "coupon"."scope" = 'order'),
	CONSTRAINT "coupon_dates_check" CHECK ("coupon"."starts_at" IS NULL OR "coupon"."ends_at" IS NULL OR "coupon"."starts_at" < "coupon"."ends_at"),
	CONSTRAINT "coupon_total_limit_check" CHECK ("coupon"."total_limit" IS NULL OR "coupon"."total_limit" > 0),
	CONSTRAINT "coupon_per_customer_limit_check" CHECK ("coupon"."per_customer_limit" IS NULL OR "coupon"."per_customer_limit" > 0),
	CONSTRAINT "coupon_revision_check" CHECK ("coupon"."revision" > 0),
	CONSTRAINT "coupon_deleted_inactive_check" CHECK ("coupon"."deleted_at" IS NULL OR NOT "coupon"."active")
);
--> statement-breakpoint
CREATE TABLE "coupon_category" (
	"coupon_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	CONSTRAINT "coupon_category_pkey" PRIMARY KEY("coupon_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "coupon_currency" (
	"coupon_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"fixed_amount" bigint,
	"minimum_subtotal" bigint,
	CONSTRAINT "coupon_currency_pkey" PRIMARY KEY("coupon_id","currency"),
	CONSTRAINT "coupon_currency_currency_check" CHECK ("coupon_currency"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "coupon_currency_terms_check" CHECK ("coupon_currency"."fixed_amount" IS NOT NULL OR "coupon_currency"."minimum_subtotal" IS NOT NULL),
	CONSTRAINT "coupon_currency_fixed_amount_check" CHECK ("coupon_currency"."fixed_amount" IS NULL OR "coupon_currency"."fixed_amount" BETWEEN 1 AND 1000000000000),
	CONSTRAINT "coupon_currency_minimum_subtotal_check" CHECK ("coupon_currency"."minimum_subtotal" IS NULL OR "coupon_currency"."minimum_subtotal" BETWEEN 0 AND 1000000000000)
);
--> statement-breakpoint
CREATE TABLE "coupon_product" (
	"coupon_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	CONSTRAINT "coupon_product_pkey" PRIMARY KEY("coupon_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "coupon_variant" (
	"coupon_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	CONSTRAINT "coupon_variant_pkey" PRIMARY KEY("coupon_id","variant_id")
);
--> statement-breakpoint
ALTER TABLE "coupon_category" ADD CONSTRAINT "coupon_category_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_currency" ADD CONSTRAINT "coupon_currency_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_product" ADD CONSTRAINT "coupon_product_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_variant" ADD CONSTRAINT "coupon_variant_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coupon_updated_at_id_idx" ON "coupon" USING btree ("updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "coupon_category_category_id_idx" ON "coupon_category" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "coupon_product_product_id_idx" ON "coupon_product" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "coupon_variant_variant_id_idx" ON "coupon_variant" USING btree ("variant_id");