-- 0001: tenancy core.
-- Every tenant-scoped table carries tenant_id, and composite foreign keys make a
-- cross-tenant reference impossible even if an application forgets a filter.

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text NOT NULL CHECK (length(name) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slug)
);

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  github_org_id bigint NOT NULL CHECK (github_org_id > 0),
  login text NOT NULL CHECK (length(login) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, github_org_id),
  UNIQUE (tenant_id, login),
  UNIQUE (id, tenant_id)
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key IN ('owner', 'admin', 'member')),
  name text NOT NULL CHECK (length(name) > 0),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key),
  UNIQUE (id, tenant_id)
);

CREATE TABLE members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  github_user_id bigint NOT NULL CHECK (github_user_id > 0),
  login text NOT NULL CHECK (length(login) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, github_user_id),
  UNIQUE (tenant_id, organization_id, login),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (organization_id, tenant_id)
    REFERENCES organizations (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE member_roles (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  member_id uuid NOT NULL,
  role_id uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, member_id, role_id),
  FOREIGN KEY (member_id, tenant_id)
    REFERENCES members (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (role_id, tenant_id)
    REFERENCES roles (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  github_installation_id bigint NOT NULL CHECK (github_installation_id > 0),
  app_slug text NOT NULL CHECK (length(app_slug) > 0),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, github_installation_id),
  UNIQUE (id, tenant_id),
  UNIQUE (id, organization_id, tenant_id),
  FOREIGN KEY (organization_id, tenant_id)
    REFERENCES organizations (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  github_repo_id bigint NOT NULL CHECK (github_repo_id > 0),
  full_name text NOT NULL CHECK (length(full_name) > 0),
  default_branch text NOT NULL DEFAULT 'main' CHECK (length(default_branch) > 0),
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, github_repo_id),
  UNIQUE (tenant_id, full_name),
  FOREIGN KEY (organization_id, tenant_id)
    REFERENCES organizations (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (installation_id, organization_id, tenant_id)
    REFERENCES installations (id, organization_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX organizations_tenant_id_idx ON organizations (tenant_id);
CREATE INDEX roles_tenant_id_idx ON roles (tenant_id);
CREATE INDEX members_tenant_organization_idx ON members (tenant_id, organization_id);
CREATE INDEX member_roles_tenant_role_idx ON member_roles (tenant_id, role_id);
CREATE INDEX installations_tenant_organization_idx ON installations (tenant_id, organization_id);
CREATE INDEX repositories_tenant_organization_idx ON repositories (tenant_id, organization_id);
CREATE INDEX repositories_tenant_full_name_idx ON repositories (tenant_id, full_name);
