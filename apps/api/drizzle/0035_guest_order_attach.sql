-- Match checkout's customer-before-order lock order while older replicas are still serving.
ALTER TABLE "customer" ADD COLUMN "email_confirmed_in_session_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_email_confirmed_in_session_check" CHECK ("customer"."email_confirmed_in_session_at" IS NULL OR "customer"."email_verified_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "sales_order" DROP CONSTRAINT "sales_order_customer_or_token_check";--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "customer_attached_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_customer_attached_at_check" CHECK ("sales_order"."customer_attached_at" IS NULL OR "sales_order"."access_token_hash" IS NOT NULL OR "sales_order"."contact_erased_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_customer_or_token_check" CHECK ("sales_order"."customer_id" IS NULL OR "sales_order"."access_token_hash" IS NULL OR "sales_order"."customer_attached_at" IS NOT NULL);
