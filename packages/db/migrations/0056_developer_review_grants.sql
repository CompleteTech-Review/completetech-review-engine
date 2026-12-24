-- Local synthetic review authority. Provisioning is an operator action; this
-- migration grants no privileges and creates no developer permission.
CREATE TABLE developer_review_credentials (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  role_oid oid NOT NULL,
  role_name name NOT NULL,
  entitlement_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz NOT NULL CHECK (valid_to > valid_from),
  PRIMARY KEY (tenant_id, role_oid),
  FOREIGN KEY (entitlement_id, tenant_id) REFERENCES entitlements(id, tenant_id) ON DELETE RESTRICT
);
REVOKE ALL ON developer_review_credentials FROM PUBLIC;
ALTER TABLE developer_review_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON developer_review_credentials AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON developer_review_credentials AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());

CREATE FUNCTION developer_review_authority_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user) AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'developer review authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER developer_review_credentials_guard BEFORE INSERT OR UPDATE OR DELETE ON developer_review_credentials FOR EACH ROW EXECUTE FUNCTION developer_review_authority_guard();
-- Protect only the synthetic key, including transitions into or out of it.
CREATE FUNCTION developer_review_entitlement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF ((TG_OP <> 'INSERT' AND OLD.key = 'ctr_developer_mock_review') OR
      (TG_OP <> 'DELETE' AND NEW.key = 'ctr_developer_mock_review')) AND
     NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user) AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'developer review authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER developer_review_entitlement_guard BEFORE INSERT OR UPDATE OR DELETE ON entitlements FOR EACH ROW EXECUTE FUNCTION developer_review_entitlement_guard();

-- Protect the deterministic synthetic tenant's billing authority while allowing
-- the admission role a column UPDATE privilege needed for SELECT FOR SHARE.
-- This is the v3 fixtureId('tenant:developer'), not a general billing policy.
CREATE FUNCTION developer_review_fixture_billing_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF ((TG_OP <> 'INSERT' AND OLD.tenant_id = '4bceca2b-8246-84fa-be81-1d9a5f874e6e'::uuid) OR
      (TG_OP <> 'DELETE' AND NEW.tenant_id = '4bceca2b-8246-84fa-be81-1d9a5f874e6e'::uuid)) AND
     NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user) AND
     NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'developer fixture billing authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER developer_fixture_account_guard BEFORE INSERT OR UPDATE OR DELETE ON billing_accounts FOR EACH ROW EXECUTE FUNCTION developer_review_fixture_billing_guard();
CREATE TRIGGER developer_fixture_channel_guard BEFORE INSERT OR UPDATE OR DELETE ON billing_channels FOR EACH ROW EXECUTE FUNCTION developer_review_fixture_billing_guard();
CREATE TRIGGER developer_fixture_subscription_guard BEFORE INSERT OR UPDATE OR DELETE ON subscriptions FOR EACH ROW EXECUTE FUNCTION developer_review_fixture_billing_guard();
