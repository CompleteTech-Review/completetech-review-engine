# Idempotency audit

Every table created by a migration is classified by how a retried write remains harmless.
The machine-readable source is `packages/db/src/idempotency-audit.ts`; the CI lint
(`pnpm idempotency:audit`, also part of `pnpm test`) fails when:

- a migrated table is missing from the audit or listed twice;
- an `idempotency_key` table no longer has the column or a unique constraint covering it;
- a `natural_key` table no longer exposes a unique/primary-key constraint;
- an audit entry cites a column that does not exist.

Adding a table therefore requires a deliberate idempotency decision. `idempotency_key`
tables persist `deriveIdempotencyKey`; `natural_key` tables rely on a unique business key;
`derived` tables inherit the key of their keyed parent; `singleton` tables have one row per
tenant; `append_only` tables keep history rather than mutating one row.

| Table                         | Mechanism       | Key columns                                                  | Why a retry is safe                                                                                                                |
| ----------------------------- | --------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `tenants`                     | natural_key     | `slug`                                                       | Tenant setup retries conflict on the unique slug.                                                                                  |
| `organizations`               | natural_key     | `tenant_id`, `github_org_id`                                 | GitHub organization identity is unique inside a tenant.                                                                            |
| `roles`                       | natural_key     | `tenant_id`, `key`                                           | Role keys are unique inside a tenant.                                                                                              |
| `members`                     | natural_key     | `tenant_id`, `github_user_id`                                | A GitHub user is a single member per tenant.                                                                                       |
| `member_roles`                | natural_key     | `tenant_id`, `member_id`, `role_id`                          | The composite primary key makes grants idempotent.                                                                                 |
| `installations`               | natural_key     | `tenant_id`, `github_installation_id`                        | Installation retries conflict on the GitHub installation ID.                                                                       |
| `repositories`                | natural_key     | `tenant_id`, `github_repo_id`                                | Repository retries conflict on the GitHub repository ID.                                                                           |
| `webhook_deliveries`          | natural_key     | `tenant_id`, `delivery_id`                                   | The GitHub delivery ID is unique per tenant.                                                                                       |
| `delivery_reconciliations`    | derived         | `tenant_id`, `delivery_id`                                   | Reconciliation attempts derive from the keyed webhook delivery.                                                                    |
| `pull_requests`               | natural_key     | `tenant_id`, `repository_id`, `github_pr_number`             | The GitHub PR number is unique per repository inside a tenant.                                                                     |
| `commit_snapshots`            | natural_key     | `tenant_id`, `repository_id`, `pull_request_id`, `head_sha`  | A snapshot is unique for a pull request head SHA.                                                                                  |
| `review_runs`                 | derived         | `tenant_id`, `commit_snapshot_id`                            | Run creation derives from the keyed commit snapshot and webhook delivery.                                                          |
| `policy_versions`             | natural_key     | `tenant_id`, `scope`, `repository_id`, `version`             | Policy versions are unique per scope and repository.                                                                               |
| `repository_config_snapshots` | natural_key     | `tenant_id`, `repository_id`, `source_branch`, `source_sha`  | A repository config snapshot is unique per branch and source SHA.                                                                  |
| `plans`                       | natural_key     | `code`                                                       | Plan codes are globally unique.                                                                                                    |
| `billing_accounts`            | singleton       | `tenant_id`                                                  | One billing account per tenant.                                                                                                    |
| `billing_channels`            | derived         | `tenant_id`, `billing_account_id`                            | Channel state derives from billing provider events; one open authoritative channel is enforced per tenant.                         |
| `subscriptions`               | derived         | `tenant_id`, `billing_account_id`                            | Subscription state derives from billing provider events.                                                                           |
| `entitlements`                | derived         | `tenant_id`, `key`                                           | Entitlement writes derive from their plan, subscription or grant; the exclusion constraint prevents overlapping effective periods. |
| `agent_manifests`             | natural_key     | `key`, `version`                                             | Agent manifest identity is the key and version pair.                                                                               |
| `agent_configurations`        | natural_key     | `tenant_id`, `repository_id`, `agent_manifest_id`, `version` | Configuration versions are unique per repository and agent.                                                                        |
| `fusion_groups`               | natural_key     | `tenant_id`, `review_run_id`, `name`                         | Fusion group names are unique inside a review run.                                                                                 |
| `fusion_group_members`        | natural_key     | `tenant_id`, `fusion_group_id`, `agent_manifest_id`          | The primary key makes membership idempotent.                                                                                       |
| `review_run_agents`           | derived         | `tenant_id`, `review_run_id`, `agent_manifest_id`            | Execution rows derive from the keyed review run and agent configuration.                                                           |
| `payment_provider_events`     | natural_key     | `provider`, `provider_event_id`                              | Provider event IDs are unique per provider.                                                                                        |
| `reconciliation_records`      | natural_key     | `provider`, `reconciliation_key`                             | Reconciliation keys are unique per provider.                                                                                       |
| `audit_events`                | append_only     | —                                                            | Append-only audit stream; the action and request ID identify the logical event.                                                    |
| `usage_ledger_accounts`       | singleton       | `tenant_id`                                                  | One ledger account per tenant.                                                                                                     |
| `usage_reservations`          | idempotency_key | `tenant_id`, `idempotency_key`                               | Reservations persist the derived idempotency key.                                                                                  |
| `usage_events`                | idempotency_key | `tenant_id`, `idempotency_key`                               | Usage events persist the derived idempotency key.                                                                                  |
| `usage_settlements`           | natural_key     | `reservation_id`                                             | One settlement per reservation.                                                                                                    |
| `model_invocations`           | idempotency_key | `tenant_id`, `idempotency_key`                               | Model invocations persist the derived idempotency key.                                                                             |
| `findings`                    | natural_key     | `tenant_id`, `review_run_id`, `fingerprint`                  | A fingerprint is unique inside a review run.                                                                                       |
| `finding_evidence`            | append_only     | —                                                            | Append-only evidence history; duplicate evidence is inert and findings dedupe by fingerprint.                                      |
| `finding_votes`               | idempotency_key | `tenant_id`, `finding_id`, `idempotency_key`                 | Votes persist the derived key and one assessment per execution.                                                                    |
| `resolution_events`           | append_only     | —                                                            | Append-only lifecycle history; partial unique indexes prevent duplicate detected events.                                           |
| `consensus_decisions`         | natural_key     | `tenant_id`, `finding_id`, `revision`                        | A consensus revision is unique per finding.                                                                                        |
| `github_publications`         | idempotency_key | `tenant_id`, `idempotency_key`                               | Review, check-run and status writes persist derived keys separately.                                                               |
| `review_checks`               | natural_key     | `tenant_id`, `review_run_id`, `name`                         | A check name is unique inside a review run.                                                                                        |
| `feedback_signals`            | idempotency_key | `tenant_id`, `idempotency_key`                               | Feedback writes persist the derived idempotency key.                                                                               |
| `suppressions`                | append_only     | `audit_event_id`                                             | Insert plus one-way revocation; the audit event identifies the originating action.                                                 |
| `overrides`                   | append_only     | `audit_event_id`                                             | Append-only; the audit event identifies the originating action.                                                                    |
| `workflow_templates`          | natural_key     | `tenant_id`, `slug`                                          | Workflow template slugs are unique inside a tenant.                                                                                |
| `workflow_versions`           | natural_key     | `tenant_id`, `template_id`, `version`                        | A workflow version number is unique per template.                                                                                  |
| `workflow_stages`             | natural_key     | `tenant_id`, `workflow_version_id`, `stage_key`              | Stage keys and ordinals are unique per workflow version.                                                                           |
