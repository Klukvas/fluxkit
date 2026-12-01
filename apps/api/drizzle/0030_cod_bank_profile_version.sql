CREATE TABLE "public"."cod_bank_profile_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_code" text NOT NULL,
	"version" integer NOT NULL,
	"contract_number" text NOT NULL,
	"merchant_tax_id" text NOT NULL,
	"iban" text NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "cod_bank_profile_version_provider_version_key" UNIQUE("provider_code","version"),
	CONSTRAINT "cod_bank_profile_version_provider_code_check" CHECK ("cod_bank_profile_version"."provider_code" COLLATE "C" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "cod_bank_profile_version_version_check" CHECK ("cod_bank_profile_version"."version" > 0),
	CONSTRAINT "cod_bank_profile_version_contract_number_check" CHECK (char_length("cod_bank_profile_version"."contract_number") BETWEEN 1 AND 64 AND "cod_bank_profile_version"."contract_number" = btrim("cod_bank_profile_version"."contract_number") AND "cod_bank_profile_version"."contract_number" COLLATE "C" !~ '[^ -~]'),
	CONSTRAINT "cod_bank_profile_version_merchant_tax_id_check" CHECK ("cod_bank_profile_version"."merchant_tax_id" COLLATE "C" ~ '^([0-9]{8}|[0-9]{10})$'),
	CONSTRAINT "cod_bank_profile_version_iban_check" CHECK ("cod_bank_profile_version"."iban" COLLATE "C" ~ '^UA[0-9]{8}[A-Z0-9]{19}$'),
	CONSTRAINT "cod_bank_profile_version_currency_check" CHECK ("cod_bank_profile_version"."currency" = 'UAH')
);
--> statement-breakpoint
ALTER TABLE "public"."cod_bank_profile_version" ADD CONSTRAINT "cod_bank_profile_version_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."admin_user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Keep the highest generation per carrier. Only the staff FK's referential action may clear the creator.
CREATE FUNCTION "public"."cod_bank_profile_version_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF pg_trigger_depth() > 1 AND OLD.created_by IS NOT NULL AND NEW.created_by IS NULL
      AND to_jsonb(NEW) - 'created_by' = to_jsonb(OLD) - 'created_by'
      AND NOT EXISTS (SELECT 1 FROM public.admin_user WHERE id = OLD.created_by) THEN
      RETURN NEW;
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM public.cod_bank_profile_version
    WHERE provider_code = OLD.provider_code AND version > OLD.version
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'COD bank profile version is protected' USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "cod_bank_profile_version_immutable" BEFORE UPDATE OR DELETE ON "public"."cod_bank_profile_version" FOR EACH ROW EXECUTE FUNCTION "public"."cod_bank_profile_version_immutable"();--> statement-breakpoint
CREATE TRIGGER "cod_bank_profile_version_no_truncate" BEFORE TRUNCATE ON "public"."cod_bank_profile_version" FOR EACH STATEMENT EXECUTE FUNCTION "public"."append_only_refuse_truncate"();
