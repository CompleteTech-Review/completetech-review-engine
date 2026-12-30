-- The migration runner executes this as the table owner in one transaction.
-- The lock precedes the all-tenant retention check, so no writer can race it.
LOCK TABLE review_unit_quotes IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_unit_quotes NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM review_unit_quotes
    WHERE additions IS NOT NULL
       OR deletions IS NOT NULL
       OR preset_depth_factor IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'cannot discard retained review unit quote inputs' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE review_unit_quotes FORCE ROW LEVEL SECURITY;
ALTER TABLE review_unit_quotes
  DROP CONSTRAINT review_unit_quotes_v1_units_match_check,
  DROP CONSTRAINT review_unit_quotes_preset_depth_factor_check,
  DROP CONSTRAINT review_unit_quotes_deletions_check,
  DROP CONSTRAINT review_unit_quotes_additions_check,
  DROP CONSTRAINT review_unit_quotes_inputs_complete_check,
  DROP COLUMN preset_depth_factor,
  DROP COLUMN deletions,
  DROP COLUMN additions;
