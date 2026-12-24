-- Subscription authority is provisioned only by the table owner. This migration
-- creates neither a connector nor a grant. Revisions are monotonic and retained.
CREATE TABLE subscription_connector_configurations (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  connector_id text NOT NULL CHECK (length(connector_id) BETWEEN 1 AND 256 AND btrim(connector_id)=connector_id),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 256 AND btrim(provider)=provider),
  terms_version text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 256 AND btrim(terms_version)=terms_version),
  revision bigint NOT NULL CHECK (revision > 0),
  PRIMARY KEY (tenant_id, connector_id)
);
CREATE TABLE subscription_terms_reviews (
  tenant_id uuid NOT NULL,
  connector_id text NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 256 AND btrim(id)=id),
  connector_revision bigint NOT NULL CHECK (connector_revision > 0),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 256 AND btrim(provider)=provider),
  terms_version text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 256 AND btrim(terms_version)=terms_version),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','revoked')),
  reviewed_by text NOT NULL CHECK (length(reviewed_by) BETWEEN 1 AND 256 AND btrim(reviewed_by)=reviewed_by),
  reviewed_at timestamptz(3) NOT NULL,
  expires_at timestamptz(3) NOT NULL CHECK (expires_at > reviewed_at),
  revision bigint NOT NULL CHECK (revision > 0),
  PRIMARY KEY (tenant_id, connector_id),
  FOREIGN KEY (tenant_id,connector_id) REFERENCES subscription_connector_configurations(tenant_id,connector_id) ON DELETE RESTRICT
);
CREATE TABLE subscription_operator_authorizations (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  role_oid oid NOT NULL,
  role_name name NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  PRIMARY KEY (tenant_id,role_oid)
);
CREATE TABLE subscription_connector_activations (
  tenant_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 256 AND btrim(idempotency_key)=idempotency_key),
  connector_id text NOT NULL,
  config_revision bigint NOT NULL,
  review_revision bigint NOT NULL,
  role_oid oid NOT NULL,
  role_name name NOT NULL,
  authorization_generation bigint NOT NULL CHECK (authorization_generation > 0),
  PRIMARY KEY (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,connector_id) REFERENCES subscription_connector_configurations(tenant_id,connector_id) ON DELETE RESTRICT
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['subscription_connector_configurations','subscription_terms_reviews','subscription_operator_authorizations','subscription_connector_activations'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',t);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',t);
  END LOOP;
END $$;
-- Only the owner may alter authority, even if an operator is accidentally
-- granted table DML. Never recycle revision identities or delete retained rows.
CREATE FUNCTION subscription_authority_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user)
     AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'subscription authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'subscription authority rows are retained'; END IF;
  IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.connector_id) IS DISTINCT FROM (OLD.tenant_id,OLD.connector_id) THEN RAISE EXCEPTION 'subscription identity is retained'; END IF;
  IF TG_OP='UPDATE' AND NEW.revision <= OLD.revision THEN RAISE EXCEPTION 'subscription revision must increase'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subscription_configuration_guard BEFORE INSERT OR UPDATE OR DELETE ON subscription_connector_configurations FOR EACH ROW EXECUTE FUNCTION subscription_authority_guard();
CREATE TRIGGER subscription_review_guard BEFORE INSERT OR UPDATE OR DELETE ON subscription_terms_reviews FOR EACH ROW EXECUTE FUNCTION subscription_authority_guard();
CREATE FUNCTION subscription_owner_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user)
     AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'subscription authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'subscription authority rows are retained'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
-- The authorization identity is retained permanently. Every authority change
-- advances the generation, including disable and re-enable; old activations
-- never revive, even if an administrator accidentally repeats a generation.
CREATE FUNCTION subscription_authorization_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user)
     AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'subscription authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'subscription authorization identity is retained'; END IF;
  IF TG_OP='INSERT' THEN
    NEW.generation := 1;
  ELSE
    IF (NEW.tenant_id,NEW.role_oid) IS DISTINCT FROM (OLD.tenant_id,OLD.role_oid) THEN
      RAISE EXCEPTION 'subscription authorization identity is retained';
    END IF;
    NEW.generation := OLD.generation + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subscription_authorization_guard BEFORE INSERT OR UPDATE OR DELETE ON subscription_operator_authorizations FOR EACH ROW EXECUTE FUNCTION subscription_authorization_guard();
CREATE TRIGGER subscription_activation_guard BEFORE INSERT OR UPDATE OR DELETE ON subscription_connector_activations FOR EACH ROW EXECUTE FUNCTION subscription_owner_guard();
-- TRUNCATE bypasses row triggers. Retain every identity, including for the owner.
CREATE TRIGGER subscription_configuration_truncate BEFORE TRUNCATE ON subscription_connector_configurations FOR EACH STATEMENT EXECUTE FUNCTION subscription_owner_guard();
CREATE TRIGGER subscription_review_truncate BEFORE TRUNCATE ON subscription_terms_reviews FOR EACH STATEMENT EXECUTE FUNCTION subscription_owner_guard();
CREATE TRIGGER subscription_authorization_truncate BEFORE TRUNCATE ON subscription_operator_authorizations FOR EACH STATEMENT EXECUTE FUNCTION subscription_authorization_guard();
CREATE TRIGGER subscription_activation_truncate BEFORE TRUNCATE ON subscription_connector_activations FOR EACH STATEMENT EXECUTE FUNCTION subscription_owner_guard();

CREATE FUNCTION subscription_enable_connector(p_tenant uuid,p_connector text,p_config bigint,p_review bigint,p_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE c record; r record; a record; actor oid; existing record; instant timestamptz;
BEGIN
  -- The function's installed path contains only its owner-controlled schema.
  -- Explicitly place pg_temp last before resolving any unqualified relation.
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('pg_catalog, %I, pg_temp', (pg_catalog.current_schemas(false))[1]), true);
  IF current_setting('transaction_isolation') <> 'read committed' OR tenant_context_id() IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'invalid subscription transaction'; END IF;
  SELECT oid INTO actor FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin;
  SELECT * INTO c FROM subscription_connector_configurations WHERE tenant_id=p_tenant AND connector_id=p_connector FOR SHARE;
  IF NOT FOUND OR c.revision IS DISTINCT FROM p_config THEN RAISE EXCEPTION 'stale subscription configuration'; END IF;
  SELECT * INTO r FROM subscription_terms_reviews WHERE tenant_id=p_tenant AND connector_id=p_connector FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription review required'; END IF;
  SELECT * INTO a FROM subscription_operator_authorizations WHERE tenant_id=p_tenant AND role_oid=actor AND role_name=session_user FOR SHARE;
  IF NOT FOUND OR NOT a.enabled THEN RAISE EXCEPTION 'subscription operator unauthorized' USING ERRCODE='42501'; END IF;
  instant := clock_timestamp();
  IF r.revision IS DISTINCT FROM p_review OR r.connector_revision <> c.revision OR r.provider <> c.provider OR r.terms_version <> c.terms_version OR r.decision <> 'approved' OR r.reviewed_at > instant OR r.expires_at <= instant THEN RAISE EXCEPTION 'subscription review not current'; END IF;
  INSERT INTO subscription_connector_activations(tenant_id,idempotency_key,connector_id,config_revision,review_revision,role_oid,role_name,authorization_generation)
  VALUES(p_tenant,p_key,p_connector,p_config,p_review,actor,session_user,a.generation) ON CONFLICT DO NOTHING;
  SELECT * INTO existing FROM subscription_connector_activations WHERE tenant_id=p_tenant AND idempotency_key=p_key;
  IF existing.connector_id IS DISTINCT FROM p_connector OR existing.config_revision IS DISTINCT FROM p_config OR existing.review_revision IS DISTINCT FROM p_review OR existing.role_oid IS DISTINCT FROM actor OR existing.role_name IS DISTINCT FROM session_user OR existing.authorization_generation IS DISTINCT FROM a.generation THEN RAISE EXCEPTION 'subscription idempotency conflict'; END IF;
  -- ON CONFLICT may wait for another transaction beyond the review's expiry.
  instant := clock_timestamp();
  IF r.reviewed_at > instant OR r.expires_at <= instant THEN RAISE EXCEPTION 'subscription review not current'; END IF;
  RETURN true;
END $$;
CREATE FUNCTION subscription_connector_effective(p_tenant uuid,p_connector text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE instant timestamptz;
BEGIN
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('pg_catalog, %I, pg_temp', (pg_catalog.current_schemas(false))[1]), true);
  instant := clock_timestamp();
  IF tenant_context_id() IS DISTINCT FROM p_tenant THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM subscription_connector_activations x
    JOIN subscription_connector_configurations c ON (c.tenant_id,c.connector_id)=(x.tenant_id,x.connector_id) AND c.revision=x.config_revision
    JOIN subscription_terms_reviews r ON (r.tenant_id,r.connector_id)=(c.tenant_id,c.connector_id) AND r.revision=x.review_revision AND r.connector_revision=c.revision AND r.provider=c.provider AND r.terms_version=c.terms_version
    JOIN subscription_operator_authorizations a ON a.tenant_id=x.tenant_id AND a.role_oid=x.role_oid AND a.role_name=x.role_name AND a.enabled AND a.generation=x.authorization_generation
    JOIN pg_catalog.pg_roles actor ON actor.oid=x.role_oid AND actor.rolname=x.role_name AND actor.rolcanlogin
    WHERE x.tenant_id=p_tenant AND x.connector_id=p_connector AND actor.rolname=session_user AND r.decision='approved' AND r.reviewed_at<=instant AND r.expires_at>instant);
END $$;
-- Pin the owner-controlled schema at installation; each function explicitly adds pg_catalog
-- first and pg_temp last before resolving any unqualified object.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION subscription_enable_connector(uuid,text,bigint,bigint,text) SET search_path = %I',current_schema());
  EXECUTE format('ALTER FUNCTION subscription_connector_effective(uuid,text) SET search_path = %I',current_schema());
END $$;
REVOKE ALL ON FUNCTION subscription_enable_connector(uuid,text,bigint,bigint,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION subscription_connector_effective(uuid,text) FROM PUBLIC;
