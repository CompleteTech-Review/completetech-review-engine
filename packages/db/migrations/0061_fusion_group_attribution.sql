-- Validate historical attribution before accepting new writes. Do not infer or
-- rewrite old lineage: an inconsistent database must be reconciled explicitly.
-- Validate across all tenants as the table owner, with DDL locks held until
-- FORCE RLS is restored in this same migration transaction.
ALTER TABLE review_run_agents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE fusion_groups NO FORCE ROW LEVEL SECURITY;
ALTER TABLE fusion_group_members NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
ALTER TABLE fusion_groups ADD CONSTRAINT fusion_groups_run_identity_key
  UNIQUE (id, tenant_id, review_run_id);
ALTER TABLE review_run_agents ADD CONSTRAINT review_run_agents_group_run_fkey
  FOREIGN KEY (fusion_group_id, tenant_id, review_run_id)
  REFERENCES fusion_groups (id, tenant_id, review_run_id) ON DELETE RESTRICT;
ALTER TABLE review_run_agents ADD CONSTRAINT review_run_agents_group_member_fkey
  FOREIGN KEY (tenant_id, fusion_group_id, agent_manifest_id)
  REFERENCES fusion_group_members (tenant_id, fusion_group_id, agent_manifest_id) ON DELETE RESTRICT;
SET LOCAL row_security = on;
ALTER TABLE review_run_agents FORCE ROW LEVEL SECURITY;
ALTER TABLE fusion_groups FORCE ROW LEVEL SECURITY;
ALTER TABLE fusion_group_members FORCE ROW LEVEL SECURITY;
