-- Run atomically as the table owner. Keep every tenant's retained classification.
-- Lock before removing FORCE so no writer can race the all-tenant retention check.
LOCK TABLE review_run_change_areas IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_run_change_areas NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM review_run_change_areas) THEN
    RAISE EXCEPTION 'cannot discard retained review run change areas' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE review_run_change_areas FORCE ROW LEVEL SECURITY;
DROP TABLE review_run_change_areas;
DROP FUNCTION prevent_review_run_change_area_mutation();
