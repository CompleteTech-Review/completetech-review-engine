/**
 * Every table created by a migration must be classified by its write key. The
 * idempotency audit test compares this list with the migrations and fails when a new
 * table is added without an entry, or when an `idempotency_key` table stops exposing the
 * column. Append-only and singleton paths document their safe-repeat semantics instead of
 * a separate persisted key.
 */
export type IdempotencyMechanism = 'idempotency_key' | 'natural_key' | 'append_only' | 'singleton';

export interface WritePathAuditEntry {
  readonly table: string;
  readonly mechanism: IdempotencyMechanism;
  readonly keyColumns: readonly string[];
  readonly note: string;
}

export const WRITE_PATH_AUDIT: readonly WritePathAuditEntry[] = Object.freeze([
  {
    table: 'eval_corpora',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'corpus_digest'],
    note: 'The store inserts once and compares retained provenance on conflict; equal provenance converges and a mismatch fails.',
  },
  {
    table: 'eval_runs',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'run_id'],
    note: 'Claims serialize by run identity, reject mismatched inputs, replay terminal receipts and fence expired-lease reclaim by epoch.',
  },
  {
    table: 'eval_results',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'run_id', 'case_id'],
    note: 'A fenced finish commits one result per case with the terminal run; same-epoch terminal retry compares the evidence digest and replays.',
  },
  {
    table: 'evidence_artifacts',
    mechanism: 'natural_key',
    keyColumns: ['id', 'tenant_id'],
    note: 'Pending reservations bind run, head, digest, size and expiry; matching retries converge and conflicts fail.',
  },
  {
    table: 'review_workflow_handoffs',
    mechanism: 'natural_key',
    keyColumns: ['run_id'],
    note: 'One canonical immutable handoff per admitted run; transitions retain its identity.',
  },
  {
    table: 'webhook_workflow_receipts',
    mechanism: 'natural_key',
    keyColumns: ['reference_id'],
    note: 'Each queued reference links to one retained handoff; conflicting reuse is rejected.',
  },
  {
    table: 'webhook_consumer_routes',
    mechanism: 'natural_key',
    keyColumns: ['reference_id'],
    note: 'The outbox trigger creates one metadata-only tenant route per queued reference.',
  },
  {
    table: 'review_execution_evidence',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'review_run_id'],
    note: 'One immutable receipt per run; replay requires the same exact head, input and configuration digests.',
  },
  {
    table: 'installation_control_grants',
    mechanism: 'natural_key',
    keyColumns: ['role_oid'],
    note: 'An administrator maps a standalone role OID and matching role name to one scoped installation control capability.',
  },
  {
    table: 'installation_lifecycle_state',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'installation_id'],
    note: 'The scoped owner capability serializes and compares the monotonic installation revision.',
  },
  {
    table: 'installation_lifecycle_receipts',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'installation_id', 'delivery_id'],
    note: 'Immutable canonical observations converge on equal delivery replay and refuse conflicting reuse.',
  },
  {
    table: 'planner_sessions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'repository_id', 'issue_number'],
    note: 'One immutable app-bound planning session per tenant repository issue.',
  },
  {
    table: 'planner_drafts',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'session_id', 'version'],
    note: 'Monotone preview versions retain exact canonical bytes and digest; repeated identical preview converges.',
  },
  {
    table: 'planner_attempts',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'session_id', 'comment_id', 'command_hash'],
    note: 'Each observed command identity has one immutable dry-run decision.',
  },
  {
    table: 'planner_comment_fences',
    mechanism: 'natural_key',
    keyColumns: ['id', 'tenant_id'],
    note: 'Every pre-read acquisition has a unique immutable per-comment fence.',
  },
  {
    table: 'planner_delivery_observations',
    mechanism: 'natural_key',
    keyColumns: ['id', 'tenant_id'],
    note: 'Each processing observation is immutable; the latest fresh observation gates sends.',
  },
  {
    table: 'planner_dry_run_authorizations',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'attempt_id'],
    note: 'A dry-run command records at most one preview authorization, never object-write authority.',
  },
  {
    table: 'planner_send_resolutions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'receipt_id', 'lease_epoch'],
    note: 'One immutable trusted no-effect attestation per fenced send.',
  },
  {
    table: 'planner_receipts',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'attempt_id'],
    note: 'One immutable comment body and fenced send/reconciliation state per decision.',
  },
  {
    table: 'planner_ignored_deliveries',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'reference_id'],
    note: 'Audited ignored deliveries converge by their trusted durable reference.',
  },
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
    keyColumns: ['tenant_id', 'app_namespace', 'github_installation_id'],
    note: 'Configured installations are app-qualified; a separate partial key preserves legacy unqualified retries.',
  },
  {
    table: 'repositories',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'github_repo_id'],
    note: 'Repository retries conflict on the GitHub repository ID.',
  },
  {
    table: 'repository_installation_bindings',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'repository_id', 'app_namespace'],
    note: 'An operator grants each app its own installation binding for a tenant repository.',
  },
  {
    table: 'webhook_deliveries',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'app_slug', 'delivery_id'],
    note: 'Delivery IDs are tenant- and app-qualified; identical IDs from different apps remain distinct.',
  },
  {
    table: 'webhook_outbox',
    mechanism: 'natural_key',
    keyColumns: ['delivery_id'],
    note: 'One durable opaque queue reference per inbox row; retries fence updates by lease epoch.',
  },
  {
    table: 'webhook_installation_routes',
    mechanism: 'natural_key',
    keyColumns: ['app_namespace', 'github_installation_id'],
    note: 'Operator-owned app-qualified installation identity projects to exactly one tenant binding.',
  },
  {
    table: 'webhook_dispatch_routes',
    mechanism: 'natural_key',
    keyColumns: ['reference_id'],
    note: 'The outbox trigger atomically projects one due-routing record per pending queue reference.',
  },
  {
    table: 'delivery_reconciliations',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'New reconciliation keys include app namespace, delivery and status; historical keys remain unchanged.',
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
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Run creation persists a key derived from the webhook delivery and commit snapshot.',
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
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Channel changes derive the key from the provider external_ref; a keyless insert without one is rejected.',
  },
  {
    table: 'subscriptions',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Subscription changes derive a session-independent key from the billing period start.',
  },
  {
    table: 'entitlements',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'key'],
    note: 'Entitlement writes are unique per tenant/key/effective period; the exclusion constraint rejects overlapping periods.',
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
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Stage execution rows derive a key from the run, manifest, optional configuration/fusion group and stage.',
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
    table: 'security_audit_events',
    mechanism: 'append_only',
    keyColumns: ['id'],
    note: 'Stable decision UUID makes equal retries idempotent; conflicting retries fail.',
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
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Suppression writes persist a key derived from the audit action; revocation stays one-way.',
  },
  {
    table: 'overrides',
    mechanism: 'idempotency_key',
    keyColumns: ['tenant_id', 'idempotency_key'],
    note: 'Override writes persist a key derived from the audit action and remain append-only.',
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
  {
    table: 'identity_oauth_states',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'app_namespace', 'github_app_id', 'state_hash'],
    note: 'A browser-bound OAuth state is prepared once per tenant/app and atomically consumed; expired states are purged before bounded admission.',
  },
  {
    table: 'identity_sessions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'app_namespace', 'github_app_id', 'session_hash'],
    note: 'Opaque session credentials are unique per tenant/app; equal creation converges only on matching immutable identity/ciphertext, rotation invalidates the old hash and revocation removes the row.',
  },
  {
    table: 'provider_connection_versions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'id', 'version'],
    note: 'Immutable tenant-scoped connection revisions converge on identical definitions; conflicting retries reject.',
  },
  {
    table: 'provider_connection_states',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'id', 'version'],
    note: 'One mutable state per connection revision; retryable enable operations and permanent revocation retain identity.',
  },
  {
    table: 'model_registry_versions',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'id', 'version'],
    note: 'Immutable tenant-scoped model revisions converge on identical definitions; conflicting retries reject.',
  },
  {
    table: 'model_registry_states',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'id', 'version'],
    note: 'One mutable state per model revision; monotonic bounded health observations and stable enable operations retain identity.',
  },
  {
    table: 'provider_activation_reviews',
    mechanism: 'natural_key',
    keyColumns: ['tenant_id', 'id'],
    note: 'Owner-provisioned immutable evidence identity; latest exact-connection revision wins, including rejection or irrevocable revocation.',
  },
  {
    table: 'allowed_model_pool_versions', mechanism: 'natural_key', keyColumns: ['tenant_id', 'id', 'version'],
    note: 'Immutable pool versions converge only on the same ordered members.',
  },
  {
    table: 'allowed_model_pool_members', mechanism: 'natural_key', keyColumns: ['tenant_id', 'pool_id', 'pool_version', 'ordinal'],
    note: 'A sealed pool version has unique ordered exact model versions.',
  },
  {
    table: 'tier_mapping_versions', mechanism: 'natural_key', keyColumns: ['tenant_id', 'id', 'version'],
    note: 'Immutable opaque tier mapping versions converge only on the same exact pool reference.',
  },
]);
