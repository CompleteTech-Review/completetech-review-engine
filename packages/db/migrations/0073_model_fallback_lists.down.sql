LOCK TABLE model_fallback_list_versions, model_fallback_list_members IN ACCESS EXCLUSIVE MODE;
ALTER TABLE model_fallback_list_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE model_fallback_list_members NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM model_fallback_list_versions) OR EXISTS (SELECT 1 FROM model_fallback_list_members) THEN
    RAISE EXCEPTION 'fallback rollback requires no retained records' USING ERRCODE = '23514';
  END IF;
END $$;
DROP TABLE model_fallback_list_members;
DROP TABLE model_fallback_list_versions;
DROP FUNCTION check_fallback_membership();
