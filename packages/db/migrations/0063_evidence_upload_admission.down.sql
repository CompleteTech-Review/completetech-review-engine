LOCK TABLE evidence_upload_admission_roles, evidence_upload_approvals, evidence_upload_receipts IN ACCESS EXCLUSIVE MODE;
ALTER TABLE evidence_upload_admission_roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE evidence_upload_approvals NO FORCE ROW LEVEL SECURITY;
ALTER TABLE evidence_upload_receipts NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM evidence_upload_admission_roles) OR EXISTS (SELECT 1 FROM evidence_upload_approvals) OR EXISTS (SELECT 1 FROM evidence_upload_receipts) THEN
    RAISE EXCEPTION 'upload admission authority and receipts must be deliberately removed before rollback';
  END IF;
END $$;
DROP FUNCTION evidence_upload_consume(uuid,jsonb);
DROP TABLE evidence_upload_receipts, evidence_upload_approvals, evidence_upload_admission_roles;
DROP FUNCTION evidence_upload_owner_guard();
