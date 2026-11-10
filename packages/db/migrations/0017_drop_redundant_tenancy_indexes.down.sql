CREATE INDEX organizations_tenant_id_idx ON organizations (tenant_id);
CREATE INDEX roles_tenant_id_idx ON roles (tenant_id);
CREATE INDEX repositories_tenant_full_name_idx ON repositories (tenant_id, full_name);
