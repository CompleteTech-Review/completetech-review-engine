-- 0020: canonical §1 role model, tenant seeding and role-grant audit.
-- The legacy owner/admin/member keys stay valid so existing grants keep resolving;
-- new tenants receive the seven canonical roles. Permission grants stay empty here:
-- the deny-by-default authorization matrix is a separate concern (#287). The audit
-- trigger records the database actor by default and can be attributed per transaction
-- with `SET LOCAL ctr.actor_type = 'user'` / `SET LOCAL ctr.actor_id = '<actor>'`.

ALTER TABLE roles DROP CONSTRAINT roles_key_check;
ALTER TABLE roles
  ADD CONSTRAINT roles_key_check CHECK (
    key IN (
      'owner',
      'admin',
      'member',
      'platform_operator',
      'org_owner_admin',
      'billing_admin',
      'repo_admin',
      'contributor_reviewer',
      'plan_approver',
      'read_only_observer'
    )
  );

INSERT INTO roles (tenant_id, key, name, permissions)
SELECT tenant.id, catalog.key, catalog.name, '{}'::jsonb
FROM tenants AS tenant
CROSS JOIN (
  VALUES
    ('platform_operator', 'Platform operator'),
    ('org_owner_admin', 'Organization owner/admin'),
    ('billing_admin', 'Billing admin'),
    ('repo_admin', 'Repository admin'),
    ('contributor_reviewer', 'Contributor/reviewer'),
    ('plan_approver', 'Plan approver'),
    ('read_only_observer', 'Read-only observer')
) AS catalog(key, name)
ON CONFLICT (tenant_id, key) DO NOTHING;

CREATE OR REPLACE FUNCTION seed_tenant_roles()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format(
    'INSERT INTO %I.roles (tenant_id, key, name, permissions)
     SELECT $1, catalog.key, catalog.name, ''{}''::jsonb
     FROM (VALUES
       (''platform_operator'', ''Platform operator''),
       (''org_owner_admin'', ''Organization owner/admin''),
       (''billing_admin'', ''Billing admin''),
       (''repo_admin'', ''Repository admin''),
       (''contributor_reviewer'', ''Contributor/reviewer''),
       (''plan_approver'', ''Plan approver''),
       (''read_only_observer'', ''Read-only observer'')
     ) AS catalog(key, name)
     ON CONFLICT (tenant_id, key) DO NOTHING',
    TG_TABLE_SCHEMA
  ) USING NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tenants_seed_roles
  AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION seed_tenant_roles();

CREATE OR REPLACE FUNCTION audit_member_role_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_tenant uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  target_member uuid := COALESCE(NEW.member_id, OLD.member_id);
  target_role uuid := COALESCE(NEW.role_id, OLD.role_id);
  tenant_exists boolean;
  role_key text;
  actor_type text := COALESCE(NULLIF(current_setting('ctr.actor_type', true), ''), 'system');
  actor_id text := COALESCE(NULLIF(current_setting('ctr.actor_id', true), ''), current_user);
  audit_action text := CASE
    WHEN TG_OP = 'INSERT' THEN 'member.role.granted'
    ELSE 'member.role.revoked'
  END;
  audit_details jsonb;
BEGIN
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.tenants WHERE id = $1)', TG_TABLE_SCHEMA)
    INTO tenant_exists USING target_tenant;
  IF NOT tenant_exists THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  EXECUTE format(
    'SELECT key FROM %I.roles WHERE id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) INTO role_key USING target_role, target_tenant;

  audit_details := jsonb_build_object('role_id', target_role, 'role_key', role_key);

  EXECUTE format(
    'INSERT INTO %I.audit_events
       (tenant_id, actor_type, actor_id, action, scope, resource_type, resource_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    TG_TABLE_SCHEMA
  ) USING
    target_tenant,
    actor_type,
    actor_id,
    audit_action,
    'member',
    'member',
    target_member::text,
    audit_details;

  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER member_roles_audit
  AFTER INSERT OR DELETE ON member_roles
  FOR EACH ROW EXECUTE FUNCTION audit_member_role_change();
