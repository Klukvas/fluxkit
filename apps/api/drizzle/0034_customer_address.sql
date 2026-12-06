CREATE TABLE "public"."customer_address" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"dedup_key" text NOT NULL,
	"address" jsonb,
	"provider_code" text,
	"pickup_point" jsonb,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_address_kind_check" CHECK ("customer_address"."kind" IN ('address', 'pickup_point')),
	CONSTRAINT "customer_address_dedup_key_check" CHECK ("customer_address"."dedup_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "customer_address_provider_code_check" CHECK ("customer_address"."provider_code" IS NULL OR "customer_address"."provider_code" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "customer_address_payload_check" CHECK (((
      "customer_address"."kind" = 'address' AND "customer_address"."provider_code" IS NULL AND "customer_address"."pickup_point" IS NULL
      AND jsonb_typeof("customer_address"."address") = 'object'
      AND jsonb_typeof("customer_address"."address"->'countryCode') = 'string'
      AND jsonb_typeof("customer_address"."address"->'city') = 'string'
      AND jsonb_typeof("customer_address"."address"->'line1') = 'string'
    ) OR (
      "customer_address"."kind" = 'pickup_point' AND "customer_address"."address" IS NULL AND "customer_address"."provider_code" IS NOT NULL
      AND jsonb_typeof("customer_address"."pickup_point") = 'object'
      AND jsonb_typeof("customer_address"."pickup_point"->'providerRef') = 'string'
      AND jsonb_typeof("customer_address"."pickup_point"->'cityRef') = 'string'
      AND jsonb_typeof("customer_address"."pickup_point"->'cityName') = 'string'
      AND jsonb_typeof("customer_address"."pickup_point"->'description') = 'string'
    )) IS TRUE)
);
--> statement-breakpoint
ALTER TABLE "public"."customer_address" ADD CONSTRAINT "customer_address_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_address_customer_dedup_key" ON "public"."customer_address" USING btree ("customer_id","dedup_key");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_address_one_default" ON "public"."customer_address" USING btree ("customer_id") WHERE "customer_address"."is_default";
