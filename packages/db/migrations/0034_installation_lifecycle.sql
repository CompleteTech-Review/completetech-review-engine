-- Administrator-provisioned capability: a login controls one existing binding.
-- This is deliberately not an ordinary tenant credential or a bootstrap claim.
CREATE TABLE installation_control_grants (
  role_oid oid PRIMARY KEY,
  role_name text NOT NULL UNIQUE,
  routing_tenant uuid NOT NULL,
  organization_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  app_namespace text NOT NULL CHECK (app_namespace IN ('review','planner')),
  github_app_id bigint NOT NULL CHECK (github_app_id > 0),
  enabled boolean NOT NULL DEFAULT true,
  FOREIGN KEY (installation_id,organization_id,routing_tenant) REFERENCES installations(id,organization_id,tenant_id),
  FOREIGN KEY (installation_id,routing_tenant,app_namespace,github_app_id) REFERENCES installations(id,tenant_id,app_namespace,github_app_id)
);
CREATE TABLE installation_lifecycle_state (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  installation_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  state text NOT NULL CHECK (state IN ('active','suspended','deleted')),
  PRIMARY KEY (tenant_id,installation_id),
  FOREIGN KEY (installation_id,tenant_id) REFERENCES installations(id,tenant_id)
);
CREATE TABLE installation_lifecycle_receipts (
  tenant_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  observation jsonb NOT NULL CHECK (jsonb_typeof(observation)='object' AND octet_length(observation::text)<=524288),
  observation_sha256 text NOT NULL CHECK (observation_sha256 ~ '^[a-f0-9]{64}$'),
  revision bigint NOT NULL CHECK (revision >= 1),
  state text NOT NULL CHECK (state IN ('active','suspended','deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,installation_id,delivery_id),
  FOREIGN KEY (installation_id,tenant_id) REFERENCES installations(id,tenant_id)
);
REVOKE ALL ON installation_control_grants, installation_lifecycle_state, installation_lifecycle_receipts FROM PUBLIC;
ALTER TABLE installation_lifecycle_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE installation_lifecycle_state FORCE ROW LEVEL SECURITY;
ALTER TABLE installation_lifecycle_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE installation_lifecycle_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON installation_lifecycle_state AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON installation_lifecycle_state AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_access ON installation_lifecycle_receipts AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON installation_lifecycle_receipts AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());

CREATE FUNCTION installation_lifecycle_owner_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user)
  THEN RAISE EXCEPTION 'installation control requires owner authority' USING ERRCODE='42501'; END IF;
  IF TG_TABLE_NAME='installation_lifecycle_receipts' AND TG_OP<>'INSERT'
  THEN RAISE EXCEPTION 'installation receipt is immutable' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER installation_control_owner_guard BEFORE INSERT OR UPDATE OR DELETE ON installation_control_grants FOR EACH ROW EXECUTE FUNCTION installation_lifecycle_owner_guard();
CREATE TRIGGER installation_state_owner_guard BEFORE INSERT OR UPDATE OR DELETE ON installation_lifecycle_state FOR EACH ROW EXECUTE FUNCTION installation_lifecycle_owner_guard();
CREATE TRIGGER installation_receipt_owner_guard BEFORE INSERT OR UPDATE OR DELETE ON installation_lifecycle_receipts FOR EACH ROW EXECUTE FUNCTION installation_lifecycle_owner_guard();
CREATE FUNCTION installation_receipt_truncate_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'installation receipt is immutable' USING ERRCODE='42501'; END $$;
CREATE TRIGGER installation_receipt_truncate_guard BEFORE TRUNCATE ON installation_lifecycle_receipts FOR EACH STATEMENT EXECUTE FUNCTION installation_receipt_truncate_guard();

-- The namespace is explicit and checked against the caller's exact function grant.
-- It is never a tenant selector. Data scope comes solely from session_user's grant.
CREATE FUNCTION installation_lifecycle_read(target_schema text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE grant_row record; installation_row record; state_row record; owner_oid oid; function_oid oid;
BEGIN
  IF target_schema IS NULL OR target_schema !~ '^[a-z_][a-z0-9_]{0,62}$' THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  SELECT p.oid,p.proowner INTO function_oid,owner_oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=target_schema AND p.proname='installation_lifecycle_read' AND pg_catalog.pg_get_function_identity_arguments(p.oid)='target_schema text'
      AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']::text[];
  IF function_oid IS NULL OR NOT pg_catalog.has_function_privilege(session_user,function_oid,'EXECUTE')
    OR owner_oid<>(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=target_schema
      AND c.relname IN ('installation_control_grants','installations','organizations','installation_lifecycle_state') AND c.relowner<>owner_oid)
  THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  EXECUTE pg_catalog.format('SELECT g.* FROM %I.installation_control_grants g JOIN pg_catalog.pg_roles r ON r.oid=g.role_oid AND r.rolname=g.role_name WHERE r.rolname=session_user AND g.enabled',target_schema) INTO grant_row;
  IF grant_row.role_oid IS NULL THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.set_config('app.tenant_id',grant_row.routing_tenant::text,true);
  EXECUTE pg_catalog.format('SELECT i.*,o.github_org_id FROM %I.installations i JOIN %I.organizations o ON o.id=i.organization_id AND o.tenant_id=i.tenant_id WHERE i.id=$1 AND i.tenant_id=$2 AND i.organization_id=$3 AND i.app_namespace=$4 AND i.github_app_id=$5',target_schema,target_schema)
    INTO installation_row USING grant_row.installation_id,grant_row.routing_tenant,grant_row.organization_id,grant_row.app_namespace,grant_row.github_app_id;
  IF installation_row.id IS NULL THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  EXECUTE pg_catalog.format('SELECT revision,state FROM %I.installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2',target_schema)
    INTO state_row USING grant_row.routing_tenant,grant_row.installation_id;
  RETURN pg_catalog.jsonb_build_object('tenantId',grant_row.routing_tenant,'organizationId',grant_row.organization_id,
    'organizationGithubId',installation_row.github_org_id::text,'installationId',grant_row.installation_id,
    'githubInstallationId',installation_row.github_installation_id::text,'app',grant_row.app_namespace,'githubAppId',grant_row.github_app_id::text,
    'revision',COALESCE(state_row.revision,0)::text,'state',CASE WHEN state_row.state='deleted' THEN 'deleted' WHEN installation_row.suspended_at IS NULL THEN 'active' ELSE 'suspended' END);
END $$;

CREATE FUNCTION installation_lifecycle_apply(target_schema text,delivery uuid,expected_revision bigint,expected_binding jsonb,observation jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE binding jsonb; grant_row record; prior record; repository jsonb; repository_uuid uuid; next_revision bigint; new_state text; selected bigint[]:=ARRAY[]::bigint[]; function_oid oid; owner_oid oid; name_conflict boolean;
BEGIN
  IF target_schema IS NULL OR target_schema !~ '^[a-z_][a-z0-9_]{0,62}$' THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  SELECT p.oid,p.proowner INTO function_oid,owner_oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=target_schema AND p.proname='installation_lifecycle_apply'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid)='target_schema text, delivery uuid, expected_revision bigint, expected_binding jsonb, observation jsonb' AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']::text[];
  IF function_oid IS NULL OR NOT pg_catalog.has_function_privilege(session_user,function_oid,'EXECUTE') OR owner_oid<>(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=target_schema AND c.relname IN ('installation_control_grants','installations','organizations','repositories','repository_installation_bindings','installation_lifecycle_state','installation_lifecycle_receipts') AND c.relowner<>owner_oid)
  THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  -- Serialize on the administrator-owned grant, then installation. Revocation waits
  -- for any earlier application; an acquisition never owns either database lock.
  EXECUTE pg_catalog.format('SELECT g.* FROM %I.installation_control_grants g JOIN pg_catalog.pg_roles r ON r.oid=g.role_oid AND r.rolname=g.role_name WHERE r.rolname=session_user AND g.enabled FOR SHARE OF g',target_schema) INTO grant_row;
  IF grant_row.role_oid IS NULL THEN RAISE EXCEPTION 'installation capability unavailable' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.set_config('app.tenant_id',grant_row.routing_tenant::text,true);
  EXECUTE pg_catalog.format('SELECT id FROM %I.installations WHERE id=$1 AND tenant_id=$2 FOR UPDATE',target_schema) INTO repository_uuid USING grant_row.installation_id,grant_row.routing_tenant;
  EXECUTE pg_catalog.format('SELECT %I.installation_lifecycle_read($1)',target_schema) INTO binding USING target_schema;
  IF binding IS NULL OR expected_binding IS NULL OR pg_catalog.jsonb_typeof(expected_binding)<>'object'
    OR (expected_binding-'state') IS DISTINCT FROM (binding-'revision'-'state') OR NOT (expected_binding ? 'state') OR expected_binding->>'state' NOT IN ('active','suspended','deleted') OR delivery IS NULL OR expected_revision IS NULL OR expected_revision<0 OR expected_revision>=9223372036854775807
    OR observation IS NULL OR pg_catalog.jsonb_typeof(observation)<>'object' OR pg_catalog.octet_length(observation::text)>524288
    OR (SELECT pg_catalog.array_agg(key ORDER BY key) FROM pg_catalog.jsonb_object_keys(observation) key)<>ARRAY['accountId','appId','installationId','repositories','state','suspendedAt']::text[]
    OR pg_catalog.jsonb_typeof(observation->'state')<>'string' OR pg_catalog.jsonb_typeof(observation->'installationId')<>'string' OR pg_catalog.jsonb_typeof(observation->'appId')<>'string' OR pg_catalog.jsonb_typeof(observation->'accountId')<>'string'
    OR observation->>'installationId' IS DISTINCT FROM binding->>'githubInstallationId' OR observation->>'appId' IS DISTINCT FROM binding->>'githubAppId' OR observation->>'accountId' IS DISTINCT FROM binding->>'organizationGithubId'
    OR observation->>'state' NOT IN ('active','suspended','deleted') OR pg_catalog.jsonb_typeof(observation->'repositories')<>'array' OR pg_catalog.jsonb_array_length(observation->'repositories')>200
    OR (observation->>'state' IN ('active','deleted') AND observation->'suspendedAt'<>'null'::jsonb)
    OR (observation->>'state'='suspended' AND (pg_catalog.jsonb_typeof(observation->'suspendedAt')<>'string' OR observation->>'suspendedAt' !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d'))
    OR (observation->>'state'<>'active' AND pg_catalog.jsonb_array_length(observation->'repositories')<>0)
  THEN RAISE EXCEPTION 'invalid installation observation' USING ERRCODE='22023'; END IF;
  EXECUTE pg_catalog.format('SELECT * FROM %I.installation_lifecycle_receipts WHERE tenant_id=$1 AND installation_id=$2 AND delivery_id=$3',target_schema) INTO prior USING grant_row.routing_tenant,grant_row.installation_id,delivery;
  IF prior.delivery_id IS NOT NULL THEN
    IF prior.observation<>observation THEN RAISE EXCEPTION 'installation receipt conflict' USING ERRCODE='23505'; END IF;
    RETURN pg_catalog.jsonb_build_object('status','replayed','revision',prior.revision::text,'state',prior.state);
  END IF;
  IF expected_binding->>'state' IS DISTINCT FROM binding->>'state' THEN RAISE EXCEPTION 'installation state changed' USING ERRCODE='40001'; END IF;
  IF (binding->>'revision')::bigint<>expected_revision THEN RAISE EXCEPTION 'installation revision changed' USING ERRCODE='40001'; END IF;
  new_state:=observation->>'state'; next_revision:=expected_revision+1;
  IF binding->>'state'='deleted' AND new_state<>'deleted' THEN RAISE EXCEPTION 'deleted installation cannot reactivate' USING ERRCODE='22023'; END IF;
  -- Validate every repository before any mutation, including exact numeric identity.
  FOR repository IN SELECT value FROM pg_catalog.jsonb_array_elements(observation->'repositories') LOOP
    IF pg_catalog.jsonb_typeof(repository)<>'object' OR (SELECT pg_catalog.array_agg(key ORDER BY key) FROM pg_catalog.jsonb_object_keys(repository) key)<>ARRAY['archived','defaultBranch','fullName','id','ownerId']::text[]
      OR pg_catalog.jsonb_typeof(repository->'id')<>'string' OR pg_catalog.jsonb_typeof(repository->'ownerId')<>'string' OR pg_catalog.jsonb_typeof(repository->'fullName')<>'string'
      OR repository->>'id' !~ '^[1-9][0-9]{0,15}$' OR (repository->>'id')::numeric>9007199254740991
      OR repository->>'ownerId' IS DISTINCT FROM binding->>'organizationGithubId'
      OR repository->>'fullName' !~ '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$'
      OR pg_catalog.jsonb_typeof(repository->'defaultBranch')<>'string' OR pg_catalog.octet_length(repository->>'defaultBranch') NOT BETWEEN 1 AND 255 OR repository->>'defaultBranch' ~ '[[:cntrl:]]'
      OR pg_catalog.jsonb_typeof(repository->'archived')<>'boolean' OR (repository->>'id')::bigint=ANY(selected)
    THEN RAISE EXCEPTION 'invalid installation repository' USING ERRCODE='22023'; END IF;
    selected:=pg_catalog.array_append(selected,(repository->>'id')::bigint);
  END LOOP;
  -- Vacate names for renamed identities and unbound retained identities. A
  -- reserved spelling outside GitHub's accepted name grammar preserves row IDs.
  -- Never retarget an identity belonging to another organization or binding.
  EXECUTE pg_catalog.format('SELECT EXISTS(SELECT 1 FROM %I.repositories r JOIN pg_catalog.jsonb_array_elements($1->''repositories'') j ON r.full_name=j->>''fullName'' AND r.github_repo_id<>(j->>''id'')::bigint WHERE r.tenant_id=$2 AND (r.organization_id<>$3 OR EXISTS(SELECT 1 FROM %I.repository_installation_bindings b WHERE b.repository_id=r.id AND b.tenant_id=r.tenant_id AND b.installation_id<>$4)))',target_schema,target_schema)
    INTO STRICT name_conflict USING observation,grant_row.routing_tenant,grant_row.organization_id,grant_row.installation_id;
  IF name_conflict THEN RAISE EXCEPTION 'repository authority conflict' USING ERRCODE='23505'; END IF;
  EXECUTE pg_catalog.format('UPDATE %I.repositories r SET full_name=''~ctr-retired/''||r.id::text WHERE r.tenant_id=$1 AND r.organization_id=$2 AND EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements($3->''repositories'') j WHERE (r.full_name=j->>''fullName'' AND r.github_repo_id<>(j->>''id'')::bigint) OR (r.github_repo_id=(j->>''id'')::bigint AND r.full_name<>j->>''fullName''))',target_schema)
    USING grant_row.routing_tenant,grant_row.organization_id,observation;
  FOR repository IN SELECT value FROM pg_catalog.jsonb_array_elements(observation->'repositories') LOOP
    EXECUTE pg_catalog.format('INSERT INTO %I.repositories(tenant_id,organization_id,installation_id,github_repo_id,full_name,default_branch,archived) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,github_repo_id) DO UPDATE SET full_name=EXCLUDED.full_name,default_branch=EXCLUDED.default_branch,archived=EXCLUDED.archived WHERE repositories.organization_id=EXCLUDED.organization_id RETURNING id',target_schema)
      INTO repository_uuid USING grant_row.routing_tenant,grant_row.organization_id,grant_row.installation_id,(repository->>'id')::bigint,repository->>'fullName',repository->>'defaultBranch',(repository->>'archived')::boolean;
    IF repository_uuid IS NULL THEN RAISE EXCEPTION 'repository authority conflict' USING ERRCODE='23505'; END IF;
    EXECUTE pg_catalog.format('INSERT INTO %I.repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,repository_id,app_namespace) DO UPDATE SET installation_id=EXCLUDED.installation_id,organization_id=EXCLUDED.organization_id,github_app_id=EXCLUDED.github_app_id WHERE repository_installation_bindings.installation_id=EXCLUDED.installation_id RETURNING repository_id',target_schema)
      INTO repository_uuid USING grant_row.routing_tenant,repository_uuid,grant_row.installation_id,grant_row.organization_id,grant_row.app_namespace,grant_row.github_app_id;
    IF repository_uuid IS NULL THEN RAISE EXCEPTION 'repository installation conflict' USING ERRCODE='23505'; END IF;
  END LOOP;
  EXECUTE pg_catalog.format('DELETE FROM %I.repository_installation_bindings b USING %I.repositories r WHERE b.repository_id=r.id AND b.tenant_id=r.tenant_id AND b.installation_id=$1 AND b.tenant_id=$2 AND b.app_namespace=$3 AND NOT(r.github_repo_id=ANY($4))',target_schema,target_schema)
    USING grant_row.installation_id,grant_row.routing_tenant,grant_row.app_namespace,selected;
  EXECUTE pg_catalog.format('UPDATE %I.installations SET suspended_at=CASE WHEN $1=''active'' THEN NULL WHEN $1=''suspended'' THEN $2::timestamptz ELSE COALESCE(suspended_at,pg_catalog.now()) END WHERE id=$3 AND tenant_id=$4',target_schema)
    USING new_state,observation->>'suspendedAt',grant_row.installation_id,grant_row.routing_tenant;
  EXECUTE pg_catalog.format('INSERT INTO %I.installation_lifecycle_state(tenant_id,installation_id,revision,state) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,installation_id) DO UPDATE SET revision=EXCLUDED.revision,state=EXCLUDED.state',target_schema)
    USING grant_row.routing_tenant,grant_row.installation_id,next_revision,new_state;
  EXECUTE pg_catalog.format('INSERT INTO %I.installation_lifecycle_receipts(tenant_id,installation_id,delivery_id,expected_revision,observation,observation_sha256,revision,state) VALUES($1,$2,$3,$4,$5,pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to($5::text,''UTF8'')),''hex''),$6,$7)',target_schema)
    USING grant_row.routing_tenant,grant_row.installation_id,delivery,expected_revision,observation,next_revision,new_state;
  RETURN pg_catalog.jsonb_build_object('status','applied','revision',next_revision::text,'state',new_state);
END $$;
REVOKE ALL ON FUNCTION installation_lifecycle_read(text),installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb),installation_lifecycle_owner_guard() FROM PUBLIC;
