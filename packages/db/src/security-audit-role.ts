/** The global denial writer is separate from every tenant data credential. */
export const SECURITY_AUDIT_ROLE_CHECK = `/* ctr_security_role */
WITH audit_table AS (
  SELECT c.oid, c.relnamespace, c.relowner FROM pg_catalog.pg_class c
  WHERE c.oid = pg_catalog.to_regclass('security_audit_events') AND c.relkind = 'r'
)
SELECT current_user = session_user
  AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
  AND NOT pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE')
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d
    WHERE d.datname = pg_catalog.current_database()
      AND pg_catalog.pg_has_role(current_user, d.datdba, 'USAGE'))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname !~ '^pg_(toast|temp)'
      AND pg_catalog.pg_has_role(current_user, n.nspowner, 'USAGE'))
  AND EXISTS (SELECT 1 FROM audit_table)
  AND NOT EXISTS (SELECT 1 FROM audit_table c
    WHERE c.relowner = r.oid OR c.relnamespace = pg_catalog.pg_my_temp_schema()
      OR pg_catalog.has_schema_privilege(current_user, c.relnamespace, 'CREATE')
      OR NOT pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT')
      OR NOT pg_catalog.has_table_privilege(current_user, c.oid, 'INSERT')
      OR pg_catalog.has_table_privilege(current_user, c.oid, 'UPDATE,DELETE,TRUNCATE,TRIGGER')
      OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'UPDATE'))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid CROSS JOIN audit_table a
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'
      AND c.oid <> a.oid AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND (c.relowner = r.oid OR pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON p.pronamespace = n.oid
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'
      AND p.prosecdef AND pg_catalog.has_function_privilege(current_user, p.oid, 'EXECUTE')) AS safe
FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`;
