LOCK TABLE developer_review_credentials IN ACCESS EXCLUSIVE MODE;
ALTER TABLE developer_review_credentials NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM developer_review_credentials) THEN
    RAISE EXCEPTION 'cannot discard developer review credentials' USING ERRCODE='23514';
  END IF;
END $$;
ALTER TABLE developer_review_credentials FORCE ROW LEVEL SECURITY;
DROP TRIGGER developer_fixture_account_guard ON billing_accounts;
DROP TRIGGER developer_fixture_channel_guard ON billing_channels;
DROP TRIGGER developer_fixture_subscription_guard ON subscriptions;
DROP FUNCTION developer_review_fixture_billing_guard();
DROP TRIGGER developer_review_entitlement_guard ON entitlements;
DROP FUNCTION developer_review_entitlement_guard();
DROP TABLE developer_review_credentials;
DROP FUNCTION developer_review_authority_guard();
