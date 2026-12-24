LOCK TABLE subscription_connector_configurations, subscription_terms_reviews, subscription_operator_authorizations, subscription_connector_activations IN ACCESS EXCLUSIVE MODE;
ALTER TABLE subscription_connector_configurations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_terms_reviews NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_operator_authorizations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_connector_activations NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM subscription_connector_configurations) OR EXISTS (SELECT 1 FROM subscription_terms_reviews) OR EXISTS (SELECT 1 FROM subscription_operator_authorizations) OR EXISTS (SELECT 1 FROM subscription_connector_activations) THEN
    RAISE EXCEPTION 'subscription authority must be deliberately removed before rollback';
  END IF;
END $$;
DROP FUNCTION subscription_connector_effective(uuid,text);
DROP FUNCTION subscription_read_configuration(uuid,text);
DROP FUNCTION subscription_read_review(uuid,text);
DROP FUNCTION subscription_enable_connector(uuid,text,bigint,bigint,text);
DROP TABLE subscription_connector_activations, subscription_operator_authorizations, subscription_terms_reviews, subscription_connector_configurations;
DROP FUNCTION subscription_authority_guard();
DROP FUNCTION subscription_authorization_guard();
DROP FUNCTION subscription_owner_guard();
DROP FUNCTION subscription_identifier_valid(text);
