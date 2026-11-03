-- 0017: drop tenancy indexes already covered by existing unique constraints.
-- organizations and roles are covered by their (tenant_id, ...) unique keys;
-- repositories.tenant_id/full_name is the exact unique key on the table.

DROP INDEX IF EXISTS organizations_tenant_id_idx;
DROP INDEX IF EXISTS roles_tenant_id_idx;
DROP INDEX IF EXISTS repositories_tenant_full_name_idx;
