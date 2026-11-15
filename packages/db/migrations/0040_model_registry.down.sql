DROP TABLE provider_activation_reviews;
DROP FUNCTION guard_provider_activation_reviews();
-- Destructive rollback: export registry records and stop their consumers first.
DROP TABLE model_registry_states;
DROP TABLE model_registry_versions;
DROP TABLE provider_connection_states;
DROP TABLE provider_connection_versions;
DROP FUNCTION guard_registry_model_state();
DROP FUNCTION guard_registry_connection_revocation();
DROP FUNCTION guard_registry_version_immutability();
DROP FUNCTION guard_registry_truncate();
