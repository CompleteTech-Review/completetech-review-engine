-- Disable writers and run transactionally as the owning migration login.
DO $$
DECLARE relation text; relation_oid oid; owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL THEN RAISE EXCEPTION 'planning rollback requires the table-owning migration login' USING ERRCODE='42501'; END IF;
  FOREACH relation IN ARRAY ARRAY['planner_manifests','planner_plan_items','planner_manifest_seals','planner_plan_approvals','planner_write_receipts','planner_write_receipt_items','planner_write_receipt_completions'] LOOP
    relation_oid := pg_catalog.to_regclass(pg_catalog.format('%I.%I',current_schema(),relation));
    IF relation_oid IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=relation_oid AND relkind='r' AND relowner=owner_oid) THEN
      RAISE EXCEPTION 'planning rollback requires ownership of every table' USING ERRCODE='42501';
    END IF;
  END LOOP;
END $$;
LOCK TABLE planner_manifests, planner_plan_items, planner_manifest_seals, planner_plan_approvals, planner_write_receipts, planner_write_receipt_items, planner_write_receipt_completions IN ACCESS EXCLUSIVE MODE;
DO $$ DECLARE relation text; BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_manifests','planner_plan_items','planner_manifest_seals','planner_plan_approvals','planner_write_receipts','planner_write_receipt_items','planner_write_receipt_completions'] LOOP
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY',relation);
  END LOOP;
END $$;
SET LOCAL row_security=off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM planner_manifests) OR EXISTS (SELECT 1 FROM planner_plan_items) OR EXISTS (SELECT 1 FROM planner_manifest_seals) OR EXISTS (SELECT 1 FROM planner_plan_approvals) OR EXISTS (SELECT 1 FROM planner_write_receipts) OR EXISTS (SELECT 1 FROM planner_write_receipt_items) OR EXISTS (SELECT 1 FROM planner_write_receipt_completions) THEN
    RAISE EXCEPTION 'retained planning evidence prevents downgrade' USING ERRCODE='23514';
  END IF;
END $$;
DROP TABLE planner_write_receipt_completions, planner_write_receipt_items, planner_write_receipts, planner_plan_approvals, planner_manifest_seals, planner_plan_items, planner_manifests;
DROP FUNCTION validate_planning_evidence();
