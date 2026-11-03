-- 0004: billing accounts, channels, plans, subscriptions and effective-dated
-- entitlements. A billing account always has exactly one open authoritative channel;
-- closing one channel and opening another happens in a single transaction.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9-]{1,31}$'),
  name text NOT NULL CHECK (length(name) > 0),
  tier text NOT NULL CHECK (tier IN ('free', 'paid', 'enterprise')),
  monthly_price_cents integer NOT NULL DEFAULT 0 CHECK (monthly_price_cents >= 0),
  annual_price_cents integer CHECK (annual_price_cents >= 0),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  is_public boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'delinquent', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);

CREATE TABLE billing_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL,
  channel text NOT NULL
    CHECK (channel IN ('disabled', 'marketplace', 'stripe', 'invoice')),
  authoritative boolean NOT NULL DEFAULT false,
  external_ref text,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (billing_account_id, tenant_id)
    REFERENCES billing_accounts (id, tenant_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX billing_channels_one_open_authoritative_idx
  ON billing_channels (tenant_id)
  WHERE authoritative AND effective_to IS NULL;

CREATE OR REPLACE FUNCTION assert_single_authoritative_billing_channel()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_tenant uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  account_exists boolean;
  authoritative_count integer;
BEGIN
  EXECUTE format(
    'SELECT EXISTS (SELECT 1 FROM %I.billing_accounts WHERE tenant_id = $1)',
    TG_TABLE_SCHEMA
  ) INTO account_exists USING target_tenant;

  -- A tenant deletion cascades the account first; there is nothing left to check.
  IF NOT account_exists THEN
    RETURN NULL;
  END IF;

  EXECUTE format(
    'SELECT count(*) FROM %I.billing_channels
     WHERE tenant_id = $1 AND authoritative AND effective_to IS NULL',
    TG_TABLE_SCHEMA
  ) INTO authoritative_count USING target_tenant;

  IF authoritative_count <> 1 THEN
    RAISE EXCEPTION
      'tenant % must have exactly one authoritative billing channel (found %)',
      target_tenant,
      authoritative_count;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER billing_accounts_require_channel
  AFTER INSERT ON billing_accounts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION assert_single_authoritative_billing_channel();

CREATE CONSTRAINT TRIGGER billing_channels_one_authoritative
  AFTER INSERT OR UPDATE OR DELETE ON billing_channels
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION assert_single_authoritative_billing_channel();

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL,
  plan_id uuid NOT NULL REFERENCES plans (id) ON DELETE RESTRICT,
  status text NOT NULL
    CHECK (status IN ('trialing', 'active', 'past_due', 'pending_change', 'cancelled', 'expired')),
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  current_period_start timestamptz NOT NULL,
  current_period_end timestamptz,
  cancel_at timestamptz,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  CHECK (current_period_end IS NULL OR current_period_end > current_period_start),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (billing_account_id, tenant_id)
    REFERENCES billing_accounts (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL,
  subscription_id uuid,
  key text NOT NULL CHECK (length(key) > 0),
  value jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('plan', 'subscription', 'enterprise_grant', 'override')),
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (billing_account_id, tenant_id)
    REFERENCES billing_accounts (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (subscription_id, tenant_id)
    REFERENCES subscriptions (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT entitlements_no_overlap EXCLUDE USING gist (
    tenant_id WITH =,
    key WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);

CREATE INDEX billing_channels_tenant_effective_idx
  ON billing_channels (tenant_id, effective_from, effective_to);
CREATE INDEX subscriptions_tenant_status_idx
  ON subscriptions (tenant_id, status, effective_from);
CREATE INDEX subscriptions_tenant_plan_idx
  ON subscriptions (tenant_id, plan_id);
CREATE INDEX entitlements_tenant_key_idx
  ON entitlements (tenant_id, key, effective_from);
