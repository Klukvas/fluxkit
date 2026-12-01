-- Hand-written pre-check (ADR 0063 §10): the status/timestamp CHECKs added below must not fail halfway with a bare
-- constraint error. Count the legacy rows that break them and refuse with that count, never repairing anything; the
-- remedy is docs/migrations/0029-cash-on-delivery.md. Only the CHECKs over existing columns can fail here: the paid_at
-- and fulfilled_at invariants, and "a COD order is never paid" (payment_method exists since 0026, so a fork may have
-- written `cod` already). The other new CHECKs read only new columns (NULL) or the new status `fulfilled_unpaid`, which
-- no legacy row can have. The CHECKs themselves stay the final guard against a row written after this count.
DO $$
DECLARE
  violating bigint;
BEGIN
  SELECT count(*) INTO violating FROM sales_order
  WHERE (status IN ('paid', 'fulfilled') AND paid_at IS NULL)
    OR (status = 'fulfilled' AND fulfilled_at IS NULL)
    OR (payment_method = 'cod' AND status = 'paid');
  IF violating > 0 THEN
    RAISE EXCEPTION 'Migration 0029 refused: % sales_order row(s) break the status/timestamp invariants (paid or fulfilled without paid_at, fulfilled without fulfilled_at, a cod order in status paid); repair them by hand from order_status_change, see docs/migrations/0029-cash-on-delivery.md', violating
      USING ERRCODE = 'check_violation';
  END IF;
END $$;--> statement-breakpoint
CREATE TABLE "cod_attention" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"shipment_id" uuid,
	"code" text NOT NULL,
	"payout_reference" text,
	"amount" bigint,
	"currency" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	CONSTRAINT "cod_attention_code_check" CHECK ("cod_attention"."code" IN ('partial_payout', 'payout_after_closure', 'cod_amount_unconfirmed', 'waybill_cancelled_after_dispatch', 'stale_carrier_answer', 'waybill_returned_before_dispatch')),
	CONSTRAINT "cod_attention_subject_check" CHECK (("cod_attention"."code" NOT IN ('partial_payout', 'payout_after_closure') OR ("cod_attention"."payout_reference" IS NOT NULL AND "cod_attention"."amount" IS NOT NULL)) AND ("cod_attention"."code" NOT IN ('cod_amount_unconfirmed', 'waybill_cancelled_after_dispatch', 'stale_carrier_answer', 'waybill_returned_before_dispatch') OR "cod_attention"."shipment_id" IS NOT NULL)),
	CONSTRAINT "cod_attention_payout_reference_check" CHECK ("cod_attention"."payout_reference" IS NULL OR (char_length("cod_attention"."payout_reference") BETWEEN 1 AND 128 AND "cod_attention"."payout_reference" = btrim("cod_attention"."payout_reference"))),
	CONSTRAINT "cod_attention_amount_check" CHECK (("cod_attention"."amount" IS NULL) = ("cod_attention"."currency" IS NULL) AND ("cod_attention"."amount" IS NULL OR ("cod_attention"."amount" > 0 AND "cod_attention"."amount" <= 1000000000000)) AND ("cod_attention"."currency" IS NULL OR "cod_attention"."currency" ~ '^[A-Z]{3}$')),
	CONSTRAINT "cod_attention_resolution_note_check" CHECK ("cod_attention"."resolution_note" IS NULL OR char_length("cod_attention"."resolution_note") BETWEEN 1 AND 500),
	CONSTRAINT "cod_attention_resolution_check" CHECK (("cod_attention"."resolved_at" IS NULL AND "cod_attention"."resolved_by" IS NULL AND "cod_attention"."resolution_note" IS NULL) OR ("cod_attention"."resolved_at" IS NOT NULL AND "cod_attention"."resolution_note" IS NOT NULL AND "cod_attention"."resolved_at" >= "cod_attention"."created_at"))
);
--> statement-breakpoint
CREATE TABLE "cod_payout" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"carrier" text NOT NULL,
	"waybill" text NOT NULL,
	"payout_reference" text NOT NULL,
	"gross_amount" bigint NOT NULL,
	"net_amount" bigint,
	"currency" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cod_payout_order_id_key" UNIQUE("order_id"),
	CONSTRAINT "cod_payout_carrier_waybill_key" UNIQUE("carrier","waybill"),
	CONSTRAINT "cod_payout_carrier_check" CHECK ("cod_payout"."carrier" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "cod_payout_waybill_check" CHECK ("cod_payout"."waybill" ~ '^[A-Za-z0-9_-]{1,64}$'),
	CONSTRAINT "cod_payout_payout_reference_check" CHECK (char_length("cod_payout"."payout_reference") BETWEEN 1 AND 128 AND "cod_payout"."payout_reference" = btrim("cod_payout"."payout_reference")),
	CONSTRAINT "cod_payout_gross_amount_check" CHECK ("cod_payout"."gross_amount" > 0 AND "cod_payout"."gross_amount" <= 1000000000000),
	CONSTRAINT "cod_payout_net_amount_check" CHECK ("cod_payout"."net_amount" IS NULL OR ("cod_payout"."net_amount" >= 0 AND "cod_payout"."net_amount" <= "cod_payout"."gross_amount")),
	CONSTRAINT "cod_payout_currency_check" CHECK ("cod_payout"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "order_status_change" DROP CONSTRAINT "order_status_change_from_status_check";--> statement-breakpoint
ALTER TABLE "order_status_change" DROP CONSTRAINT "order_status_change_to_status_check";--> statement-breakpoint
ALTER TABLE "sales_order" DROP CONSTRAINT "sales_order_status_check";--> statement-breakpoint
ALTER TABLE "reservation" ADD COLUMN "expiry_held" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "cod_shipment_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "cod_closure_disposition" text;--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "cod_closure_evidence" text;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "operation" text;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "operation_token" uuid;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "operation_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "cod_amount" bigint;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "cod_currency" text;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "cod_confirmed_amount" bigint;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "cod_confirmed_currency" text;--> statement-breakpoint
ALTER TABLE "shipment_status_change" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "shipping_method" ADD COLUMN "cod_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Moved above the foreign keys by hand: the composite foreign keys below need this unique key to exist.
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_order_id_id_key" UNIQUE("order_id","id");--> statement-breakpoint
ALTER TABLE "cod_attention" ADD CONSTRAINT "cod_attention_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_attention" ADD CONSTRAINT "cod_attention_order_id_shipment_id_fkey" FOREIGN KEY ("order_id","shipment_id") REFERENCES "public"."shipment"("order_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_attention" ADD CONSTRAINT "cod_attention_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "public"."admin_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_payout" ADD CONSTRAINT "cod_payout_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_payout" ADD CONSTRAINT "cod_payout_order_id_shipment_id_fkey" FOREIGN KEY ("order_id","shipment_id") REFERENCES "public"."shipment"("order_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_payout" ADD CONSTRAINT "cod_payout_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."admin_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cod_attention_open_key" ON "cod_attention" USING btree ("order_id","code",coalesce("payout_reference", ''),coalesce("shipment_id"::text, ''),coalesce("amount", -1)) WHERE "cod_attention"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "cod_attention_order_id_created_at_idx" ON "cod_attention" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "cod_attention_open_created_at_idx" ON "cod_attention" USING btree ("created_at") WHERE "cod_attention"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "cod_attention_resolved_by_idx" ON "cod_attention" USING btree ("resolved_by");--> statement-breakpoint
CREATE INDEX "cod_payout_created_by_idx" ON "cod_payout" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "shipment_operation_claimed_at_idx" ON "shipment" USING btree ("operation_claimed_at") WHERE "shipment"."operation" IS NOT NULL;--> statement-breakpoint
-- One active shipment per order (0006), except that a COD waybill which came back (`returned`) before dispatch no longer
-- holds its order, so the order may get a new label (ADR 0063, step 3 review). Non-COD rows keep the 0006 rule. Placed
-- after the new cod_amount column by hand; the down migration restores the 0006 definition exactly.
DROP INDEX "shipment_order_id_active_key";--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_order_id_active_key" ON "shipment" USING btree ("order_id") WHERE "shipment"."status" NOT IN ('cancelled', 'failed') AND NOT ("shipment"."status" = 'returned' AND "shipment"."cod_amount" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_expiry_held_check" CHECK (NOT "reservation"."expiry_held" OR "reservation"."status" = 'active');--> statement-breakpoint
ALTER TABLE "order_status_change" ADD CONSTRAINT "order_status_change_from_status_check" CHECK ("order_status_change"."from_status" IS NULL OR "order_status_change"."from_status" IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'expired', 'fulfilled_unpaid'));--> statement-breakpoint
ALTER TABLE "order_status_change" ADD CONSTRAINT "order_status_change_to_status_check" CHECK ("order_status_change"."to_status" IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'expired', 'fulfilled_unpaid'));--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_paid_at_check" CHECK ("sales_order"."status" NOT IN ('paid', 'fulfilled') OR "sales_order"."paid_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_fulfilled_at_check" CHECK ("sales_order"."status" NOT IN ('fulfilled', 'fulfilled_unpaid') OR "sales_order"."fulfilled_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_shipment_check" CHECK ("sales_order"."status" <> 'fulfilled_unpaid' OR "sales_order"."cod_shipment_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_fulfilled_unpaid_paid_at_check" CHECK ("sales_order"."status" <> 'fulfilled_unpaid' OR "sales_order"."paid_at" IS NULL);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_paid_status_check" CHECK ("sales_order"."payment_method" IS DISTINCT FROM 'cod' OR "sales_order"."status" <> 'paid');--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_shipment_method_check" CHECK ("sales_order"."cod_shipment_id" IS NULL OR "sales_order"."payment_method" = 'cod');--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_closure_disposition_check" CHECK ("sales_order"."cod_closure_disposition" IS NULL OR "sales_order"."cod_closure_disposition" IN ('returned', 'lost'));--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_closure_state_check" CHECK ("sales_order"."cod_closure_disposition" IS NULL OR ("sales_order"."status" = 'cancelled' AND "sales_order"."payment_method" = 'cod' AND "sales_order"."fulfilled_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_closure_unpaid_check" CHECK ("sales_order"."status" <> 'cancelled' OR "sales_order"."cod_closure_disposition" IS NULL OR "sales_order"."paid_at" IS NULL);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_closure_evidence_check" CHECK ("sales_order"."cod_closure_evidence" IS NULL OR ("sales_order"."cod_closure_disposition" IS NOT NULL AND char_length("sales_order"."cod_closure_evidence") BETWEEN 1 AND 500));--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_status_check" CHECK ("sales_order"."status" IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'expired', 'fulfilled_unpaid'));--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_operation_check" CHECK ("shipment"."operation" IS NULL OR "shipment"."operation" IN ('create', 'cancel'));--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_operation_claim_check" CHECK (("shipment"."operation" IS NULL) = ("shipment"."operation_token" IS NULL) AND ("shipment"."operation" IS NULL) = ("shipment"."operation_claimed_at" IS NULL));--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_operation_cod_check" CHECK ("shipment"."operation" IS NULL OR "shipment"."cod_amount" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_cod_amount_check" CHECK (("shipment"."cod_amount" IS NULL) = ("shipment"."cod_currency" IS NULL) AND ("shipment"."cod_amount" IS NULL OR ("shipment"."cod_amount" > 0 AND "shipment"."cod_amount" <= 1000000000000)) AND ("shipment"."cod_currency" IS NULL OR "shipment"."cod_currency" ~ '^[A-Z]{3}$'));--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_cod_confirmed_amount_check" CHECK (("shipment"."cod_confirmed_amount" IS NULL) = ("shipment"."cod_confirmed_currency" IS NULL) AND ("shipment"."cod_confirmed_amount" IS NULL OR ("shipment"."cod_amount" IS NOT NULL AND "shipment"."cod_confirmed_amount" > 0 AND "shipment"."cod_confirmed_amount" <= 1000000000000)) AND ("shipment"."cod_confirmed_currency" IS NULL OR "shipment"."cod_confirmed_currency" ~ '^[A-Z]{3}$'));--> statement-breakpoint
ALTER TABLE "shipment_status_change" ADD CONSTRAINT "shipment_status_change_reason_check" CHECK ("shipment_status_change"."reason" IS NULL OR char_length("shipment_status_change"."reason") BETWEEN 1 AND 500);--> statement-breakpoint
ALTER TABLE "shipping_method" ADD CONSTRAINT "shipping_method_cod_enabled_check" CHECK (NOT "shipping_method"."cod_enabled" OR ("shipping_method"."provider_code" IS NOT NULL AND "shipping_method"."kind" <> 'store_pickup'));--> statement-breakpoint
-- Hand-written part (drizzle-kit models neither this foreign key nor triggers). The order's pinned COD shipment is one
-- of its own: (id, cod_shipment_id) -> shipment (order_id, id). Not in the Drizzle schema because orders.ts cannot
-- import shipping.ts (shipping.ts imports orders.ts); cash-on-delivery-migration.spec.ts asserts it in the migrated
-- database.
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_cod_shipment_id_fkey" FOREIGN KEY ("id","cod_shipment_id") REFERENCES "public"."shipment"("order_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- A payout line settles one cash-on-delivery order exactly (ADR 0063 §4 and §10, step 2 review): the order pays by COD,
-- the gross is the order total in the order currency and the shipment is the order's pinned COD shipment. Cross-table
-- rules a CHECK cannot state. FOR SHARE keeps those order columns stable until the inserting transaction ends (the
-- order-side trigger below refuses changing them once the line exists). A missing order is left to the foreign key, so
-- its error stays the usual 23503. INSERT only: cod_payout_immutable refuses every UPDATE.
CREATE FUNCTION "cod_payout_requires_cod_order"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  method text;
  total bigint;
  order_currency text;
  pinned_shipment uuid;
BEGIN
  SELECT payment_method, total_amount, currency, cod_shipment_id
    INTO method, total, order_currency, pinned_shipment
    FROM sales_order WHERE id = NEW.order_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF method IS DISTINCT FROM 'cod' THEN
    RAISE EXCEPTION 'cod_payout is only for a cash-on-delivery order' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.gross_amount <> total THEN
    RAISE EXCEPTION 'cod_payout gross_amount must equal the order total_amount' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.currency <> order_currency THEN
    RAISE EXCEPTION 'cod_payout currency must equal the order currency' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.shipment_id IS DISTINCT FROM pinned_shipment THEN
    RAISE EXCEPTION 'cod_payout shipment_id must be the order''s pinned cod_shipment_id' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "cod_payout_requires_cod_order" BEFORE INSERT ON "cod_payout" FOR EACH ROW EXECUTE FUNCTION "cod_payout_requires_cod_order"();--> statement-breakpoint
-- The payout line is the settlement record: a correction is an attention item and a manual accounting step, never an
-- UPDATE or a DELETE (like order_discount_immutable in 0028, SQLSTATE 23001). Its order and shipment are RESTRICT, so no
-- foreign key action deletes it: every DELETE is refused, whatever the trigger depth. A settled COD order and its pinned
-- shipment therefore stay for good; the test fixtures leave them as inert history. The one change allowed is the
-- foreign key's own SET NULL of created_by when that admin user is deleted (a referential action runs at trigger depth
-- above 1), exactly as the append-only journals of 0004 and 0006 allow it for actor_admin_id.
CREATE FUNCTION "cod_payout_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND OLD.created_by IS NOT NULL AND NEW.created_by IS NULL
    AND to_jsonb(NEW) - 'created_by' = to_jsonb(OLD) - 'created_by' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'cod_payout is immutable: % is not allowed', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "cod_payout_immutable" BEFORE UPDATE OR DELETE ON "cod_payout" FOR EACH ROW EXECUTE FUNCTION "cod_payout_immutable"();--> statement-breakpoint
-- Row triggers do not fire on TRUNCATE: the statement-level guard of 0011 refuses it (also through TRUNCATE ... CASCADE),
-- like every table with an immutable or append-only row trigger. A bulk wipe of settlement records is never a cleanup.
CREATE TRIGGER "cod_payout_no_truncate" BEFORE TRUNCATE ON "cod_payout" FOR EACH STATEMENT EXECUTE FUNCTION "append_only_refuse_truncate"();--> statement-breakpoint
-- An order with a payout line keeps the payment method and the pinned shipment the line was checked against (defence in
-- depth, step 2 review). The payout insert reads the order FOR SHARE, so the two triggers cannot pass each other.
CREATE FUNCTION "sales_order_cod_payout_pinned"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM cod_payout WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'sales_order payment_method and cod_shipment_id cannot change while a cod_payout line exists'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "sales_order_cod_payout_pinned" BEFORE UPDATE OF "payment_method", "cod_shipment_id" ON "sales_order" FOR EACH ROW WHEN (OLD."payment_method" IS DISTINCT FROM NEW."payment_method" OR OLD."cod_shipment_id" IS DISTINCT FROM NEW."cod_shipment_id") EXECUTE FUNCTION "sales_order_cod_payout_pinned"();
