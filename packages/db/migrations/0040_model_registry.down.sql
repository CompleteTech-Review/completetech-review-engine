-- Disposable owner inverse, executed in one transaction. Lock every table before
-- inspecting any of them so concurrent writes cannot race the retention check.
LOCK TABLE provider_connection_versions, provider_connection_states,
  model_registry_versions, model_registry_states, provider_activation_reviews
  IN ACCESS EXCLUSIVE MODE;
ALTER TABLE provider_connection_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE provider_connection_states NO FORCE ROW LEVEL SECURITY;
ALTER TABLE model_registry_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE model_registry_states NO FORCE ROW LEVEL SECURITY;
ALTER TABLE provider_activation_reviews NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_connection_versions)
    OR EXISTS (SELECT 1 FROM provider_connection_states)
    OR EXISTS (SELECT 1 FROM model_registry_versions)
    OR EXISTS (SELECT 1 FROM model_registry_states)
    OR EXISTS (SELECT 1 FROM provider_activation_reviews) THEN
    RAISE EXCEPTION 'registry rollback requires no retained registry records' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE provider_connection_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE provider_connection_states FORCE ROW LEVEL SECURITY;
ALTER TABLE model_registry_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE model_registry_states FORCE ROW LEVEL SECURITY;
ALTER TABLE provider_activation_reviews FORCE ROW LEVEL SECURITY;
DROP TABLE provider_activation_reviews;
DROP FUNCTION guard_provider_activation_reviews();
DROP TABLE model_registry_states;
DROP TABLE model_registry_versions;
DROP TABLE provider_connection_states;
DROP TABLE provider_connection_versions;
DROP FUNCTION guard_registry_model_state();
DROP FUNCTION guard_registry_connection_revocation();
DROP FUNCTION guard_registry_version_immutability();
DROP FUNCTION guard_registry_truncate();
