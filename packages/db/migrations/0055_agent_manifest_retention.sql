-- A committed run-agent binding permanently retains the exact global manifest.
-- Refuse to silently omit historical bindings when migrations run under forced RLS.
LOCK TABLE review_run_agents, model_invocations, agent_manifests IN ACCESS EXCLUSIVE MODE;
-- Migrations run as table owner, which is normally subject to FORCE RLS.
-- The exclusive lock keeps this temporary change invisible to other sessions.
ALTER TABLE review_run_agents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE model_invocations NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;

CREATE TABLE agent_manifest_retention (
  agent_manifest_id uuid PRIMARY KEY REFERENCES agent_manifests(id) ON DELETE RESTRICT
);
INSERT INTO agent_manifest_retention(agent_manifest_id)
SELECT agent_manifest_id FROM review_run_agents
UNION
SELECT agent_manifest_id FROM model_invocations WHERE agent_manifest_id IS NOT NULL;
ALTER TABLE review_run_agents FORCE ROW LEVEL SECURITY;
ALTER TABLE model_invocations FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = on;

-- Retention is append-only even for a role with accidental table write grants.
CREATE FUNCTION prevent_agent_manifest_retention_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'agent manifest retention is immutable';
END;
$$;
REVOKE ALL ON FUNCTION prevent_agent_manifest_retention_mutation() FROM PUBLIC;
CREATE TRIGGER agent_manifest_retention_no_update_delete
  BEFORE UPDATE OR DELETE ON agent_manifest_retention FOR EACH ROW
  EXECUTE FUNCTION prevent_agent_manifest_retention_mutation();
CREATE TRIGGER agent_manifest_retention_no_truncate
  BEFORE TRUNCATE ON agent_manifest_retention FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_agent_manifest_retention_mutation();


-- These functions execute only as triggers. The definer must own the catalog and
-- retention table; callers get neither catalog access nor EXECUTE permission.
CREATE FUNCTION retain_run_agent_manifest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE locked_id uuid;
BEGIN
  IF TG_TABLE_NAME NOT IN ('review_run_agents', 'model_invocations') OR TG_TABLE_SCHEMA IS DISTINCT FROM (
    SELECT n.nspname FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    JOIN pg_namespace n ON n.oid=p.pronamespace WHERE t.tgrelid=TG_RELID AND t.tgname=TG_NAME
  ) THEN
    RAISE EXCEPTION 'invalid retention trigger target';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'manifest retention requires read committed isolation';
  END IF;
  IF TG_TABLE_NAME = 'review_run_agents' AND TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
      OR NEW.review_run_id IS DISTINCT FROM OLD.review_run_id
      OR NEW.agent_manifest_id IS DISTINCT FROM OLD.agent_manifest_id
      OR NEW.configuration_id IS DISTINCT FROM OLD.configuration_id
      OR NEW.fusion_group_id IS DISTINCT FROM OLD.fusion_group_id
      OR NEW.stage IS DISTINCT FROM OLD.stage THEN
      RAISE EXCEPTION 'run agent binding is immutable';
    END IF;
    RETURN NEW;
  END IF;
  -- Invocation changes to other fields do not create a new manifest use.
  IF TG_TABLE_NAME = 'model_invocations' AND TG_OP = 'UPDATE'
      AND NEW.agent_manifest_id IS NOT DISTINCT FROM OLD.agent_manifest_id THEN
    RETURN NEW;
  END IF;
  IF NEW.agent_manifest_id IS NULL THEN RETURN NEW; END IF;
  IF TG_WHEN = 'BEFORE' THEN
    IF TG_TABLE_NAME = 'review_run_agents' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'ctr-run-agent-v1:' || TG_TABLE_SCHEMA || ':' || NEW.tenant_id::text || ':' || NEW.review_run_id::text, 0));
    END IF;
    EXECUTE format('SELECT id FROM %I.agent_manifests WHERE id=$1 FOR UPDATE', TG_TABLE_SCHEMA)
      INTO locked_id USING NEW.agent_manifest_id;
    IF locked_id IS NULL THEN
      RAISE EXCEPTION 'agent manifest missing';
    END IF;
  ELSE
    EXECUTE format('INSERT INTO %I.agent_manifest_retention(agent_manifest_id) VALUES ($1) ON CONFLICT DO NOTHING', TG_TABLE_SCHEMA)
      USING NEW.agent_manifest_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION retain_run_agent_manifest() FROM PUBLIC;
CREATE TRIGGER review_run_agents_retain_manifest
  BEFORE INSERT OR UPDATE ON review_run_agents FOR EACH ROW EXECUTE FUNCTION retain_run_agent_manifest();
CREATE TRIGGER review_run_agents_retain_manifest_after
  AFTER INSERT ON review_run_agents FOR EACH ROW EXECUTE FUNCTION retain_run_agent_manifest();
CREATE TRIGGER model_invocations_retain_manifest
  BEFORE INSERT OR UPDATE OF agent_manifest_id ON model_invocations FOR EACH ROW
  EXECUTE FUNCTION retain_run_agent_manifest();
CREATE TRIGGER model_invocations_retain_manifest_after
  AFTER INSERT OR UPDATE OF agent_manifest_id ON model_invocations FOR EACH ROW
  EXECUTE FUNCTION retain_run_agent_manifest();

-- All direct and helper inserts share the same advisory lock above. Reject new
-- duplicates, while leaving pre-existing ambiguous history untouched. This is
-- invoker security so the caller's enforced tenant policy scopes the lookup.
CREATE FUNCTION reject_duplicate_run_agent_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE matches bigint;
BEGIN
  IF NEW.configuration_id IS NULL AND NEW.fusion_group_id IS NULL THEN
    EXECUTE format('SELECT count(*) FROM %I.review_run_agents WHERE tenant_id=$1 AND review_run_id=$2 AND agent_manifest_id=$3 AND stage=$4 AND configuration_id IS NULL AND fusion_group_id IS NULL', TG_TABLE_SCHEMA)
      INTO matches USING NEW.tenant_id, NEW.review_run_id, NEW.agent_manifest_id, NEW.stage;
    IF matches > 1 THEN
      RAISE EXCEPTION 'duplicate run agent binding' USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION reject_duplicate_run_agent_binding() FROM PUBLIC;
CREATE TRIGGER review_run_agents_no_duplicate_binding
  AFTER INSERT ON review_run_agents FOR EACH ROW EXECUTE FUNCTION reject_duplicate_run_agent_binding();


CREATE FUNCTION prevent_retained_agent_manifest_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE retained boolean;
BEGIN
  IF TG_TABLE_NAME <> 'agent_manifests' OR TG_TABLE_SCHEMA IS DISTINCT FROM (
    SELECT n.nspname FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    JOIN pg_namespace n ON n.oid=p.pronamespace WHERE t.tgrelid=TG_RELID AND t.tgname=TG_NAME
  ) THEN
    RAISE EXCEPTION 'invalid retention trigger target';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'manifest retention requires read committed isolation';
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.agent_manifest_retention WHERE agent_manifest_id=$1)', TG_TABLE_SCHEMA)
    INTO retained USING OLD.id;
  IF retained THEN
    RAISE EXCEPTION 'agent manifest % is retained and is immutable', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION prevent_retained_agent_manifest_mutation() FROM PUBLIC;
CREATE TRIGGER agent_manifests_immutable_when_retained
  BEFORE UPDATE OR DELETE ON agent_manifests FOR EACH ROW
  EXECUTE FUNCTION prevent_retained_agent_manifest_mutation();
