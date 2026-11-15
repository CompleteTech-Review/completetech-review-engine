-- Owner-only inverse: stop callers and preserve all retained definitions first.
LOCK TABLE allowed_model_pool_versions, allowed_model_pool_members, tier_mapping_versions IN ACCESS EXCLUSIVE MODE;
ALTER TABLE allowed_model_pool_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE allowed_model_pool_members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tier_mapping_versions NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM allowed_model_pool_versions) OR EXISTS (SELECT 1 FROM allowed_model_pool_members)
    OR EXISTS (SELECT 1 FROM tier_mapping_versions) THEN
    RAISE EXCEPTION 'pool rollback requires no retained records' USING ERRCODE = '23514';
  END IF;
END $$;
DROP TABLE tier_mapping_versions;
DROP TABLE allowed_model_pool_members;
DROP TABLE allowed_model_pool_versions;
DROP FUNCTION check_pool_membership();
