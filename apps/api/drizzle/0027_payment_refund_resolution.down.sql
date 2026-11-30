-- Refuse to discard operator refund evidence. A resolution whose actor was deleted (actor NULL) still holds its outcome,
-- evidence and time, so every added column is checked. Only a clean, unused addition can be reversed (ADR 0062 §5).
BEGIN;
LOCK TABLE payment_refund IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM payment_refund
    WHERE resolution_outcome IS NOT NULL
      OR resolution_evidence_reference IS NOT NULL
      OR resolution_actor_admin_id IS NOT NULL
      OR resolved_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot remove the refund resolution columns while stored refund resolutions exist';
  END IF;
END $$;
ALTER TABLE payment_refund DROP CONSTRAINT payment_refund_resolution_state_check;
ALTER TABLE payment_refund DROP CONSTRAINT payment_refund_resolution_check;
ALTER TABLE payment_refund DROP CONSTRAINT payment_refund_resolved_at_check;
ALTER TABLE payment_refund DROP CONSTRAINT payment_refund_resolution_evidence_reference_check;
ALTER TABLE payment_refund DROP CONSTRAINT payment_refund_resolution_outcome_check;
DROP INDEX payment_refund_resolution_actor_admin_id_idx;
ALTER TABLE payment_refund DROP CONSTRAINT payment_refund_resolution_actor_admin_id_fkey;
ALTER TABLE payment_refund DROP COLUMN resolved_at;
ALTER TABLE payment_refund DROP COLUMN resolution_actor_admin_id;
ALTER TABLE payment_refund DROP COLUMN resolution_evidence_reference;
ALTER TABLE payment_refund DROP COLUMN resolution_outcome;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796042642247;
COMMIT;
