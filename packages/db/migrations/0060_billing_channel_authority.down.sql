DROP FUNCTION current_billing_channel();
DROP TRIGGER billing_channels_prevent_truncate ON billing_channels;
DROP FUNCTION prevent_billing_channel_truncate();
DROP TRIGGER billing_accounts_require_channel ON billing_accounts;
DROP TRIGGER billing_channels_one_authoritative ON billing_channels;
DROP TRIGGER billing_accounts_authority_lock ON billing_accounts;
DROP TRIGGER billing_channels_authority_lock ON billing_channels;
DROP FUNCTION check_billing_channel_authority();
DROP FUNCTION lock_billing_channel_authority();
ALTER TABLE billing_channels DROP CONSTRAINT billing_channels_authority_no_overlap;
CREATE CONSTRAINT TRIGGER billing_accounts_require_channel AFTER INSERT ON billing_accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_single_authoritative_billing_channel();
CREATE CONSTRAINT TRIGGER billing_channels_one_authoritative AFTER INSERT OR UPDATE OR DELETE ON billing_channels
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_single_authoritative_billing_channel();
