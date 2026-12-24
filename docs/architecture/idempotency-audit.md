# Idempotency audit

Every table created by a migration is classified by how a retried write remains harmless.
The machine-readable source is `packages/db/src/idempotency-audit.ts`; the CI lint
(`pnpm idempotency:audit`, also part of the database test job) creates a fresh schema,
applies all migrations and inspects the final catalogs. It fails when:

- a migrated table is missing from the audit or listed twice;
- an `idempotency_key`, `natural_key` or `singleton` entry does not have a matching unique
  or exclusion constraint in the final schema;
- an `append_only` entry does not have a mutation-preventing trigger;
- an audit entry cites a column that does not exist.

Adding a table therefore requires a deliberate idempotency decision. `idempotency_key`
tables persist a derived or event-derived key (the remaining columns are added in
`0019_idempotency_keys.sql`); `natural_key` tables rely on a unique business key or an
exclusion constraint; `singleton` tables have one row per tenant; `append_only` tables keep
history rather than mutating one row.

| Table                                   | Mechanism       | Key columns                    | Why a retry is safe                                                              |
| --------------------------------------- | --------------- | ------------------------------ | -------------------------------------------------------------------------------- |
| `subscription_connector_configurations` | natural_key     | `tenant_id`, `connector_id`    | Retained configuration identity with increasing revision.                        |
| `subscription_terms_reviews`            | natural_key     | `tenant_id`, `connector_id`    | Retained current review with increasing revision.                                |
| `subscription_operator_authorizations`  | natural_key     | `tenant_id`, `role_oid`        | Retained tenant and login identity with advancing generation.                    |
| `evidence_upload_admission_roles`       | natural_key     | `tenant_id`, `role_oid`        | One login binding per tenant and database role.                                  |
| `evidence_upload_approvals`             | natural_key     | `tenant_id`, `review_run_id`   | One operator approval per tenant and review run.                                 |
| `evidence_upload_receipts`              | natural_key     | `tenant_id`, `token_digest`    | One admission per tenant and verified token during the replay and quota windows. |
| `subscription_connector_activations`    | idempotency_key | `tenant_id`, `idempotency_key` | Retries compare connector, revisions, login and authorization generation.        |

| Table                            | Mechanism       | Key columns                                                  | Why a retry is safe                                                                                                  |
| -------------------------------- | --------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `shared_context_artifacts`       | natural_key     | `tenant_id`, `review_run_id`                                 | Serialized first committed encrypted artifact; retries verify the retained bytes.                                    |
| `context_snapshots`              | natural_key     | `id`, `tenant_id`                                            | Caller-assigned immutable identity; compare retained fields before accepting a retry.                                |
| `tool_executions`                | natural_key     | `id`, `tenant_id`                                            | Caller-assigned immutable identity; compare retained fields before accepting a retry.                                |
| `model_invocation_lineage`       | natural_key     | `tenant_id`, `model_invocation_id`                           | One immutable record per invocation; compare retained fields on retry.                                               |
| `review_unit_quotes`             | idempotency_key | `tenant_id`, `idempotency_key`                               | Duplicate keys conflict; callers must compare the retained quote before treating a retry as equal.                   |
| `credit_ledger_entries`          | idempotency_key | `tenant_id`, `idempotency_key`                               | Duplicate keys conflict; callers must compare the retained entry before treating a retry as equal.                   |
| `planner_interviews`             | natural_key     | `tenant_id`, `session_id`                                    | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_engagements`  | natural_key     | `tenant_id`, `interview_id`, `specialist_id`                 | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_rounds`       | natural_key     | `tenant_id`, `interview_id`, `round_number`                  | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_questions`    | natural_key     | `tenant_id`, `interview_id`, `question_number`               | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_options`      | natural_key     | `tenant_id`, `question_id`, `option_key`                     | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_round_seals`  | natural_key     | `tenant_id`, `round_id`                                      | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_completions`  | natural_key     | `tenant_id`, `interview_id`                                  | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `planner_interview_observations` | natural_key     | `tenant_id`, `fence_id`                                      | Each fence has one immutable observation; repeated unavailable attempts use distinct fences.                         |
| `planner_interview_answers`      | natural_key     | `tenant_id`, `observation_id`, `question_id`                 | Duplicate keys reject; retained payload comparison is needed for retry equivalence.                                  |
| `eval_corpora`                   | natural_key     | `tenant_id`, `corpus_digest`                                 | Insert-on-conflict followed by a provenance comparison converges for equal data and rejects a mismatch.              |
| `eval_runs`                      | natural_key     | `tenant_id`, `run_id`                                        | Serialized claims compare identity, replay terminal receipts and fence lease reclaim with an epoch.                  |
| `eval_results`                   | natural_key     | `tenant_id`, `run_id`, `case_id`                             | A fenced finish commits results with the terminal run; same-epoch replay compares the evidence digest.               |
| `tenants`                        | natural_key     | `slug`                                                       | Tenant setup retries conflict on the unique slug.                                                                    |
| `organizations`                  | natural_key     | `tenant_id`, `github_org_id`                                 | GitHub organization identity is unique inside a tenant.                                                              |
| `roles`                          | natural_key     | `tenant_id`, `key`                                           | Role keys are unique inside a tenant.                                                                                |
| `members`                        | natural_key     | `tenant_id`, `github_user_id`                                | A GitHub user is a single member per tenant.                                                                         |
| `member_roles`                   | natural_key     | `tenant_id`, `member_id`, `role_id`                          | The composite primary key makes grants idempotent.                                                                   |
| `installations`                  | natural_key     | `tenant_id`, `github_installation_id`                        | Installation retries conflict on the GitHub installation ID.                                                         |
| `repositories`                   | natural_key     | `tenant_id`, `github_repo_id`                                | Repository retries conflict on the GitHub repository ID.                                                             |
| `webhook_deliveries`             | natural_key     | `tenant_id`, `delivery_id`                                   | The GitHub delivery ID is unique per tenant.                                                                         |
| `delivery_reconciliations`       | idempotency_key | `tenant_id`, `idempotency_key`                               | Reconciliation writes persist a key derived from the webhook delivery and attempt.                                   |
| `pull_requests`                  | natural_key     | `tenant_id`, `repository_id`, `github_pr_number`             | The GitHub PR number is unique per repository inside a tenant.                                                       |
| `commit_snapshots`               | natural_key     | `tenant_id`, `repository_id`, `pull_request_id`, `head_sha`  | A snapshot is unique for a pull request head SHA.                                                                    |
| `review_runs`                    | idempotency_key | `tenant_id`, `idempotency_key`                               | Run creation persists a key derived from the webhook delivery and commit snapshot.                                   |
| `policy_versions`                | natural_key     | `tenant_id`, `scope`, `repository_id`, `version`             | Policy versions are unique per scope and repository.                                                                 |
| `repository_config_snapshots`    | natural_key     | `tenant_id`, `repository_id`, `source_branch`, `source_sha`  | A repository config snapshot is unique per branch and source SHA.                                                    |
| `plans`                          | natural_key     | `code`                                                       | Plan codes are globally unique.                                                                                      |
| `billing_accounts`               | singleton       | `tenant_id`                                                  | One billing account per tenant.                                                                                      |
| `billing_channels`               | idempotency_key | `tenant_id`, `idempotency_key`                               | Channel changes derive the key from the provider external_ref; a keyless insert without one is rejected.             |
| `subscriptions`                  | idempotency_key | `tenant_id`, `idempotency_key`                               | Subscription changes derive a session-independent key from the billing period start.                                 |
| `developer_review_credentials`   | natural_key     | `tenant_id`, `role_oid`                                      | One owner-provisioned credential per tenant and role; compare retained grant fields before accepting a retry.        |
| `entitlements`                   | natural_key     | `tenant_id`, `key`                                           | Entitlement writes are unique per tenant/key/effective period; the exclusion constraint rejects overlapping periods. |
| `agent_manifests`                | natural_key     | `key`, `version`                                             | Agent manifest identity is the key and version pair.                                                                 |
| `agent_manifest_retention`       | natural_key     | `agent_manifest_id`                                          | A manifest retains one permanent marker across all run bindings.                                                     |
| `agent_configurations`           | natural_key     | `tenant_id`, `repository_id`, `agent_manifest_id`, `version` | Configuration versions are unique per repository and agent.                                                          |
| `fusion_groups`                  | natural_key     | `tenant_id`, `review_run_id`, `name`                         | Fusion group names are unique inside a review run.                                                                   |
| `fusion_group_members`           | natural_key     | `tenant_id`, `fusion_group_id`, `agent_manifest_id`          | The primary key makes membership idempotent.                                                                         |
| `review_run_agents`              | idempotency_key | `tenant_id`, `idempotency_key`                               | Stage execution rows derive a key from the run, manifest, optional configuration/fusion group and stage.             |
| `payment_provider_events`        | natural_key     | `provider`, `provider_event_id`                              | Provider event IDs are unique per provider; 0048 retains rows (DELETE/TRUNCATE refused) and freezes event identity.  |
| `reconciliation_records`         | natural_key     | `provider`, `reconciliation_key`                             | Reconciliation keys are unique per provider; 0048 makes claims immutable (UPDATE/DELETE/TRUNCATE refused).           |
| `security_audit_events`          | append_only     | `id`                                                         | Stable decision UUID deduplicates equal retries; conflicting payloads fail.                                          |
| `audit_events`                   | append_only     | —                                                            | Append-only audit stream; the action and request ID identify the logical event.                                      |
| `usage_ledger_accounts`          | singleton       | `tenant_id`                                                  | One ledger account per tenant.                                                                                       |
| `usage_reservations`             | idempotency_key | `tenant_id`, `idempotency_key`                               | Reservations persist the derived idempotency key.                                                                    |
| `usage_events`                   | idempotency_key | `tenant_id`, `idempotency_key`                               | Usage events persist the derived idempotency key.                                                                    |
| `usage_settlements`              | natural_key     | `reservation_id`                                             | One settlement per reservation.                                                                                      |
| `model_invocations`              | idempotency_key | `tenant_id`, `idempotency_key`                               | Model invocations persist the derived idempotency key.                                                               |
| `findings`                       | natural_key     | `tenant_id`, `review_run_id`, `fingerprint`                  | A fingerprint is unique inside a review run.                                                                         |
| `finding_evidence`               | append_only     | —                                                            | Append-only evidence history; duplicate evidence is inert and findings dedupe by fingerprint.                        |
| `finding_votes`                  | idempotency_key | `tenant_id`, `finding_id`, `idempotency_key`                 | Votes persist the derived key and one assessment per execution.                                                      |
| `resolution_events`              | append_only     | —                                                            | Append-only lifecycle history; partial unique indexes prevent duplicate detected events.                             |
| `consensus_decisions`            | natural_key     | `tenant_id`, `finding_id`, `revision`                        | A consensus revision is unique per finding.                                                                          |
| `github_publications`            | idempotency_key | `tenant_id`, `idempotency_key`                               | Review, check-run and status writes persist derived keys separately.                                                 |
| `review_checks`                  | natural_key     | `tenant_id`, `review_run_id`, `name`                         | A check name is unique inside a review run.                                                                          |
| `feedback_signals`               | idempotency_key | `tenant_id`, `idempotency_key`                               | Feedback writes persist the derived idempotency key.                                                                 |
| `suppressions`                   | idempotency_key | `tenant_id`, `idempotency_key`                               | Suppression writes persist a key derived from the audit action; revocation stays one-way.                            |
| `overrides`                      | idempotency_key | `tenant_id`, `idempotency_key`                               | Override writes persist a key derived from the audit action and remain append-only.                                  |
| `workflow_templates`             | natural_key     | `tenant_id`, `slug`                                          | Workflow template slugs are unique inside a tenant.                                                                  |
| `workflow_versions`              | natural_key     | `tenant_id`, `template_id`, `version`                        | A workflow version number is unique per template.                                                                    |
| `workflow_stages`                | natural_key     | `tenant_id`, `workflow_version_id`, `stage_key`              | Stage keys and ordinals are unique per workflow version.                                                             |

Evaluation retries depend on the store protocol, not just immutability. The primary keys
above prevent duplicate identities; the store compares corpus provenance after a conflict,
serializes run claims, and commits case results and terminal state together. A running
claim with matching identity and runtime provenance is busy until its lease expires, then
can be reclaimed with a new epoch. Terminal claim replay checks corpus, configuration and
baseline identity; a finish retry requires the same epoch and evidence digest. A stale
epoch or conflicting evidence is rejected. Corpus and result update/delete, run deletion,
and truncation are refused; terminal run evidence is retained. These retention protections
preserve replay evidence but do not themselves make an insert idempotent. The catalog audit
checks key existence, not the store's comparisons, transaction boundaries or fencing; those
behaviors require the evaluation store and runtime tests.

The quote and credit-entry paths are immutable, but a unique key alone does not prove
that two attempted payloads agree. No posting service or conflict comparison is supplied
by migration 0052. The catalog audit verifies their non-null unique keys; the ledger and
tenant matrix PostgreSQL tests verify mutation guards, foreign keys and row isolation.

Migration 0053 retains interview identities and immutable records for sessions,
engagements, rounds, questions, options, seals, completions, observations and
answers. Their natural keys prevent duplicate identities; treating a conflict as
a successful retry requires comparing the retained payload. Catalog checks do not
prove payload equivalence or external GitHub identity and permission claims.

Interview observations may retain multiple unavailable attempts for the same delivery
reference on distinct fences. A partial unique index permits one terminal observation
per tenant and reference; treating a conflict as an equivalent retry still requires
payload comparison.

The shared-context adapter holds a transaction-scoped advisory lock for each tenant/run while the encoder and authenticated envelope complete. It inserts a `context_snapshots` lineage row and encrypted artifact atomically; a failed transaction permits retry, and an uncertain commit must be resolved by reading again. The adapter requires a trusted authenticated envelope and key service, with tenant, run, head, lineage ID, plaintext digest and expiry bound as authenticated context. It caps plaintext at 4 MiB and envelope bytes at 6 MiB. Expired or unverifiable artifacts fail closed and are not replaced. The caller independently authorizes the tenant and rechecks the admitted capture before each use; storage isolation alone is not authorization. Existing retention and key provisioning gates remain in force.

Migration 0059 keys structured scope records by tenant and draft, with an additional
record key for requirements, recommendations and checks. The publication records
also key on `kind`. The seal checks the complete child set against the immutable
preview before a separate transaction can attest to posting. Duplicate keys
reject. Callers must compare retained payloads to establish retry equivalence.
The post record alone cannot establish remote publication.

Migration 0064 retains immutable manifests, approvals and write receipts.
Callers must retain their assigned UUIDs across retries and compare the full
stored record. An item key identifies one item in the manifest and one
readback in its receipt. The manifest has one seal and the receipt has one
completion. These keys govern storage only. A trusted writer must separately
reconcile any ambiguous remote operation before attempting another write.

Migration 0065 stores one receipt per tenant and probe invocation ID. The
registry assigns a fresh ID to each invocation and retains it for the store
operation. Reusing the ID rejects the transaction, including its health update.
Inspect the stored result before treating a duplicate as an equivalent retry.
Repeating the provider call is a new invocation.

Migration 0066 stores one routing decision per tenant and review run. Replaying a
write requires the same snapshot, head, input digest, model version, depth floor
and decision. A different input or result conflicts. This storage guarantee cannot
prevent concurrent model calls. A caller must serialize work and reserve the
required budget before allowing a paid invocation.

Migration 0067 stores one immutable diff analysis per tenant and review run.
A retry must reproduce the admitted snapshot, head, pinned inputs and normalized
selection and score. A conflicting plan is rejected before a caller can use it.
