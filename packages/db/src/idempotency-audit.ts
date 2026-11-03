/**
 * Every table created by a migration must be classified by its write key. The
 * idempotency audit test compares this list with the migrations and fails when a new
 * table is added without an entry, or when an `idempotency_key` table stops exposing the
 * column. Append-only, derived and singleton paths document the parent or natural key
 * they rely on instead of a separate persisted key.
 */
export type IdempotencyMechanism =
  'idempotency_key' | 'natural_key' | 'derived' | 'append_only' | 'singleton';

export interface WritePathAuditEntry {
  readonly table: string;
  readonly mechanism: IdempotencyMechanism;
  readonly keyColumns: readonly string[];
  readonly note: string;
}

export const WRITE_PATH_AUDIT: readonly WritePathAuditEntry[] = Object.freeze([
  {
    table: 'tenants',
    mechanism: 'natural_key',
    keyColumns: ['slug'],
    note: 'Tenant setup retries conflict on the unique slug.',
  },
  {
    table: 'organizations',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'github_org_id'],
    note: 'GitHub organization identity is unique inside a tenant.',
  },
  {
    table: 'roles',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'key'],
    note: 'Role keys are unique inside a tenant.',
  },
  {
    table: 'members',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'github_user_id'],
    note: 'A GitHub user is a single member per tenant.',
  },
  {
    table: 'member_roles',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'member_id', 'role_id'],
    note: 'The composite primary key makes grants idempotent.',
  },
  {
    table: 'installations',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'github_installation_id'],
    note: 'Installation retries conflict on the GitHub installation ID.',
  },
  {
    table: 'repositories',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'github_repo_id'],
    note: 'Repository retries conflict on the GitHub repository ID.',
  },
  {
    table: 'webhook_deliveries',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'delivery_id'],
    note: 'The GitHub delivery ID is unique per tenant.',
  },
  {
    table: 'delivery_reconciliations',
    mechanism: 'derived',
    keyColumns: ['tenant_id', 'delivery_id'],
    note: 'Reconciliation attempts derive from the keyed webhook delivery.',
  },
  {
    table: 'pull_requests',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'repository_id', 'github_pr_number'],
    note: 'The GitHub PR number is unique per repository inside a tenant.',
  },
  {
    table: 'commit_snapshots',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'repository_id', 'pull_request_id', 'head_sha'],
    note: 'A snapshot is unique for a pull request head SHA.',
  },
  {
    table: 'review_runs',
    mechanism: 'derived',
    keyColumns: ['tenant_id', 'commit_snapshot_id'],
    note: 'Run creation derives from the keyed commit snapshot and webhook delivery.',
  },
  {
    table: 'policy_versions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'scope', 'repository_id', 'version'],
    note: 'Policy versions are unique per scope and repository.',
  },
  {
    table: 'repository_config_snapshots',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'repository_id', 'source_branch', 'source_sha'],
    note: 'A repository config snapshot is unique per branch and source SHA.',
  },
  {
    table: 'plans',
    mechanism: 'natural_key',
    keyColumns: ['code'],
    note: 'Plan codes are globally unique.',
  },
  {
    table: 'billing_accounts',
    mechanism: 'singleton',
    keyColumns: ['tenant_id'],
    note: 'One billing account per tenant.',
  },
  {
    table: 'billing_channels',
    mechanism: 'derived',
    keyColumns: ['tenant_id', 'billing_account_id'],
    note: 'Channel state derives from billing provider events; one open authoritative channel is enforced per tenant.',
  },
  {
    table: 'subscriptions',
    mechanism: 'derived',
    keyColumns: ['tenant_id', 'billing_account_id'],
    note: 'Subscription state derives from billing provider events.',
  },
  {
    table: 'entitlements',
    mechanism: 'derived',
    keyColumns: ['tenant_id', 'key'],
    note: 'Entitlement writes derive from their plan, subscription or grant; the exclusion constraint prevents overlapping effective periods.',
  },
  {
    table: 'agent_manifests',
    mechanism: 'natural_key',
    keyColumns: ['key', 'version'],
    note: 'Agent manifest identity is the key and version pair.',
  },
  {
    table: 'agent_configurations',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'repository_id', 'agent_manifest_id', 'version'],
    note: 'Configuration versions are unique per repository and agent.',
  },
  {
    table: 'fusion_groups',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'review_run_id', 'name'],
    note: 'Fusion group names are unique inside a review run.',
  },
  {
    table: 'fusion_group_members',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'fusion_group_id', 'agent_manifest_id'],
    note: 'The primary key makes membership idempotent.',
  },
  {
    table: 'review_run_agents',
    mechanism: 'derived',
    keyColumns: ['tenant_id', 'review_run_id', 'agent_manifest_id'],
    note: 'Execution rows derive from the keyed review run and agent configuration.',
  },
  {
    table: 'payment_provider_events',
    mechanism: 'natural_key',
    keyColumns: ['provider', 'provider_event_id'],
    note: 'Provider event IDs are unique per provider.',
  },
  {
    table: 'reconciliation_records',
    mechanism: 'natural_key',
    keyColumns: ['provider', 'reconciliation_key'],
    note: 'Reconciliation keys are unique per provider.',
  },
  {
    table: 'audit_events',
    mechanism: 'append_only',
    keyColumns: [],
    note: 'Append-only audit stream; the action and request ID identify the logical event.',
  },
  {
    table: 'usage_ledger_accounts',
    mechanism: 'singleton',
    keyColumns: ['tenant_id'],
    note: 'One ledger account per tenant.',
  },
  {
    table: 'usage_reservations',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Reservations persist the derived idempotency key.',
  },
  {
    table: 'usage_events',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Usage events persist the derived idempotency key.',
  },
  {
    table: 'usage_settlements',
    mechanism: 'natural_key',
    keyColumns: ['reservation_id'],
    note: 'One settlement per reservation.',
  },
  {
    table: 'model_invocations',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Model invocations persist the derived idempotency key.',
  },
  {
    table: 'findings',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'review_run_id', 'fingerprint'],
    note: 'A fingerprint is unique inside a review run.',
  },
  {
    table: 'finding_evidence',
    mechanism: 'append_only',
    keyColumns: [],
    note: 'Append-only evidence history; duplicate evidence is inert and findings dedupe by fingerprint.',
  },
  {
    table: 'finding_votes',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'finding_id', 'idempotency_key'],
    note: 'Votes persist the derived key and one assessment per execution.',
  },
  {
    table: 'resolution_events',
    mechanism: 'append_only',
    keyColumns: [],
    note: 'Append-only lifecycle history; partial unique indexes prevent duplicate detected events.',
  },
  {
    table: 'consensus_decisions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'finding_id', 'revision'],
    note: 'A consensus revision is unique per finding.',
  },
  {
    table: 'github_publications',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Review, check-run and status writes persist derived keys separately.',
  },
  {
    table: 'review_checks',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'review_run_id', 'name'],
    note: 'A check name is unique inside a review run.',
  },
  {
    table: 'feedback_signals',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Feedback writes persist the derived idempotency key.',
  },
  {
    table: 'suppressions',
    mechanism: 'append_only',
    keyColumns: ['audit_event_id'],
    note: 'Insert plus one-way revocation; the audit event identifies the originating action.',
  },
  {
    table: 'overrides',
    mechanism: 'append_only',
    keyColumns: ['audit_event_id'],
    note: 'Append-only; the audit event identifies the originating action.',
  },
  {
    table: 'workflow_templates',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'slug'],
    note: 'Workflow template slugs are unique inside a tenant.',
  },
  {
    table: 'workflow_versions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'template_id', 'version'],
    note: 'A workflow version number is unique per template.',
  },
  {
    table: 'workflow_stages',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'workflow_version_id', 'stage_key'],
    note: 'Stage keys and ordinals are unique per workflow version.',
  },
]);
