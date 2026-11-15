-- Trusted administrator only. psql variables are identifiers/literals, not SQL.
-- This creates a NEW dedicated login; configure its authentication separately
-- through the approved secret manager. No password is accepted or emitted here.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp;
SELECT :'tenant_id'::uuid::text AS dashboard_tenant_id \gset
CREATE TEMP TABLE ctr_dashboard_target (
  tenant_id uuid NOT NULL,
  role_name text NOT NULL CHECK (role_name ~ '^ctr_dashboard_[a-z0-9_]{1,40}$')
) ON COMMIT DROP;
SELECT set_config('app.tenant_id', :'tenant_id'::uuid::text, true);
INSERT INTO ctr_dashboard_target VALUES (
  (SELECT id FROM :"database_schema".tenants WHERE id = :'tenant_id'::uuid),
  :'dashboard_role'
);
-- Only the canonical ordinary base table can supply global identifiers.
-- Reject drift before any grants: a view may execute with its owner's authority.
CREATE TEMP TABLE ctr_dashboard_catalog_kind (safe boolean NOT NULL CHECK (safe)) ON COMMIT DROP;
INSERT INTO ctr_dashboard_catalog_kind
SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = :'database_schema' AND c.relname = 'agent_manifests' AND c.relkind = 'r'
);
CREATE ROLE :"dashboard_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
  NOCREATEROLE NOREPLICATION NOINHERIT;
SELECT current_database() AS dashboard_database \gset
GRANT CONNECT ON DATABASE :"dashboard_database" TO :"dashboard_role";
GRANT USAGE ON SCHEMA :"database_schema" TO :"dashboard_role";
GRANT SELECT (id, slug) ON :"database_schema".tenants TO :"dashboard_role";
GRANT SELECT (tenant_id, status) ON :"database_schema".review_runs TO :"dashboard_role";
GRANT SELECT (tenant_id, agent_manifest_id, stage, status)
  ON :"database_schema".review_run_agents TO :"dashboard_role";
GRANT SELECT (id, key) ON :"database_schema".agent_manifests TO :"dashboard_role";
GRANT SELECT (tenant_id, id) ON :"database_schema".findings TO :"dashboard_role";
GRANT SELECT (tenant_id, finding_id, signal)
  ON :"database_schema".feedback_signals TO :"dashboard_role";

-- A new login still inherits PUBLIC grants. Fail instead of pretending narrow
-- direct grants revoke unsafe ambient schema, relation or function access.
CREATE TEMP TABLE ctr_dashboard_safety (safe boolean NOT NULL CHECK (safe)) ON COMMIT DROP;
INSERT INTO ctr_dashboard_safety SELECT
  NOT pg_catalog.has_database_privilege(:'dashboard_role', current_database(), 'CREATE')
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace n
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND pg_catalog.has_schema_privilege(:'dashboard_role', n.oid, 'CREATE')
  )
  AND (
    WITH expected(name, tenant_column) AS (VALUES
      ('tenants', 'id'), ('review_runs', 'tenant_id'),
      ('review_run_agents', 'tenant_id'), ('findings', 'tenant_id'),
      ('feedback_signals', 'tenant_id'))
    SELECT count(*) = 5 AND bool_and(COALESCE(
      c.relkind IN ('r', 'p') AND c.relrowsecurity AND c.relforcerowsecurity
      AND 2 = (
        SELECT count(*) FROM pg_catalog.pg_policy p
        WHERE p.polrelid = c.oid
          AND ((p.polname = 'ctr_tenant_guard' AND NOT p.polpermissive)
            OR (p.polname = 'ctr_tenant_access' AND p.polpermissive))
          AND p.polcmd = '*' AND p.polroles = ARRAY[0]::oid[]
          AND pg_catalog.pg_get_expr(p.polqual, p.polrelid) =
            format('(%I = %I.tenant_context_id())', expected.tenant_column, :'database_schema')
          AND pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) =
            format('(%I = %I.tenant_context_id())', expected.tenant_column, :'database_schema')
      ), false))
    FROM expected LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = :'database_schema'
    LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = expected.name
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND (
        pg_catalog.has_table_privilege(:'dashboard_role', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR pg_catalog.has_any_column_privilege(:'dashboard_role', c.oid, 'INSERT,UPDATE,REFERENCES')
        OR EXISTS (
          SELECT 1 FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND pg_catalog.has_column_privilege(:'dashboard_role', c.oid, a.attnum, 'SELECT')
            AND NOT (n.nspname = :'database_schema' AND (
              (c.relname = 'tenants' AND a.attname IN ('id', 'slug'))
              OR (c.relname = 'review_runs' AND a.attname IN ('tenant_id', 'status'))
              OR (c.relname = 'review_run_agents' AND a.attname IN ('tenant_id', 'agent_manifest_id', 'stage', 'status'))
              OR (c.relname = 'agent_manifests' AND c.relkind = 'r' AND a.attname IN ('id', 'key'))
              OR (c.relname = 'findings' AND a.attname IN ('tenant_id', 'id'))
              OR (c.relname = 'feedback_signals' AND a.attname IN ('tenant_id', 'finding_id', 'signal'))
            ))
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind = 'S'
      -- SQL may reorder WHERE predicates. Keep the type-sensitive privilege
      -- function behind CASE so non-sequence catalog rows cannot abort the
      -- safety check before the relation-kind filter is applied.
      AND CASE WHEN c.relkind = 'S' THEN
        pg_catalog.has_sequence_privilege(:'dashboard_role', c.oid, 'SELECT,USAGE,UPDATE')
        ELSE false END
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND p.prosecdef
      AND pg_catalog.has_function_privilege(:'dashboard_role', p.oid, 'EXECUTE')
  );

-- Unlike a datasource dropdown or mutable app.tenant_id, these predicates can
-- only be changed by the table owner. Existing restrictive tenant policies stay.
CREATE POLICY :"dashboard_role" ON :"database_schema".tenants
  AS RESTRICTIVE FOR SELECT TO :"dashboard_role"
  USING (id = :'tenant_id'::uuid);
CREATE POLICY :"dashboard_role" ON :"database_schema".review_runs
  AS RESTRICTIVE FOR SELECT TO :"dashboard_role"
  USING (tenant_id = :'tenant_id'::uuid);
CREATE POLICY :"dashboard_role" ON :"database_schema".review_run_agents
  AS RESTRICTIVE FOR SELECT TO :"dashboard_role"
  USING (tenant_id = :'tenant_id'::uuid);
CREATE POLICY :"dashboard_role" ON :"database_schema".findings
  AS RESTRICTIVE FOR SELECT TO :"dashboard_role"
  USING (tenant_id = :'tenant_id'::uuid);
CREATE POLICY :"dashboard_role" ON :"database_schema".feedback_signals
  AS RESTRICTIVE FOR SELECT TO :"dashboard_role"
  USING (tenant_id = :'tenant_id'::uuid);
ALTER ROLE :"dashboard_role" IN DATABASE :"dashboard_database"
  SET app.tenant_id = :'dashboard_tenant_id';
ALTER ROLE :"dashboard_role" IN DATABASE :"dashboard_database"
  SET search_path = pg_catalog, :"database_schema", pg_temp;
ALTER ROLE :"dashboard_role" IN DATABASE :"dashboard_database"
  SET default_transaction_read_only = on;
COMMIT;
