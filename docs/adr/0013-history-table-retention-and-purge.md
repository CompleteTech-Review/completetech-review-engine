# 0013 — History table retention, legal holds, and archive-before-purge

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-12-07
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #986 (related: #767, #855, #978, #846, #703)

## Context

CompleteTech Review protects operational, publication, audit, and billing history
with `ON DELETE RESTRICT` foreign keys, forced tenant Row Level Security
([ADR-0010](0010-enforced-tenant-database-sessions.md)), and append-only or
retention triggers (such as migration `0048_payment_event_retention`, ledger
immutability guards, and security-audit append-only controls). Those protections
prevent accidental or malicious deletion of evidence, but without an explicit
retention and purge policy the database cannot support lawful lifecycle expiry
or tenant offboarding without risking either unbounded growth or unsafe ad-hoc
workarounds that weaken RLS or immutability guards.

Issue #986 requires an explicit decision on retention windows, legal/billing
holds, tenant offboarding behavior, and the archive-before-purge path for
`ON DELETE RESTRICT` history tables before purge jobs are implemented.

## Decision drivers

- Preserve auditability, billing dispute integrity, and anti-replay guarantees;
  never weaken forced tenant RLS or runtime immutability triggers to make a
  deletion succeed.
- Separate short-horizon operational review artifacts from long-horizon
  financial, payment, reconciliation, and security audit records.
- Ensure legal holds and active billing disputes strictly override automated
  expiry and tenant-deletion requests, failing closed on ambiguity.
- Require verifiable encrypted archival before any eligible historical row is
  purged.

## Options considered

| Option                                                                                               | Benefits                                                                                                             | Costs and risks                                                               |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Tiered retention (90d operational / 7y financial & audit) + archive-before-purge via restricted role | Bounds operational storage while meeting 7-year financial/audit obligations; preserves RLS and immutability triggers | Requires dedicated archival/purge job, hold registry, and runbook drills      |
| Retain all history tables indefinitely with no purge path                                            | Zero purge implementation complexity                                                                                 | Unbounded operational table growth; cannot fulfill post-hold offboarding      |
| Allow tenant application roles to cascade-delete history rows                                        | Simplifies offboarding SQL                                                                                           | Violates ADR-0010, audit integrity, and 0048 payment-event retention contract |

## Decision

Adopt **tiered retention windows** with **mandatory hold precedence** and an
**archive-before-purge restricted-role execution contract**:

### 1. Default retention windows

| Record class                                | Representative tables                                                                                                                                                                              | Minimum retention window                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Operational review & run history            | `review_runs`, `review_run_agents`, `findings`, `finding_evidence`, `resolution_events`, `overrides`, `suppressions`, `github_publications`, `review_checks`, `planner_drafts`, `planner_receipts` | **90 days** after terminal completion (unless extended by tenant contract or active hold) |
| Financial, billing, payment & audit history | `payment_provider_events`, `reconciliation_records`, `usage_ledger_accounts`, `usage_reservations`, `usage_events`, `usage_settlements`, `audit_events`, `security_audit_events`                   | **7 calendar years** from record creation / settlement finality                           |

Enterprise agreements may configure longer retention windows, never shorter than
statutory or billing-dispute floors.

### 2. Legal hold, billing dispute, and tenant offboarding precedence

- **Hold precedence:** Any active legal hold, regulatory preservation order, or
  unresolved billing/payment dispute MUST block purge atomically and fail closed
  with zero row mutation until an authorized actor records hold release.
- **Tenant offboarding:** Offboarding suspends active credentials, bindings, and
  processing immediately, then applies tiered retention:
  - Operational review/run history becomes eligible for archive-before-purge once
    holds clear and the retention window (or verified contractual erasure window)
    expires.
  - Financial, payment, reconciliation, and security audit records are **not**
    silently erased on tenant offboarding; they remain retained under minimal
    attribution until the 7-year statutory floor and all holds have cleared.

### 3. Archive-before-purge restricted-role execution contract

Ordinary application roles, tenant sessions, and webhook/worker credentials MUST
continue to have `DELETE` and `TRUNCATE` refused on protected history tables,
and `ON DELETE RESTRICT` foreign keys plus immutability triggers MUST remain
intact. Any future purge implementation for eligible expired records MUST follow
four fail-closed stages under a dedicated, least-privilege **retention-purge
role** (distinct from application runtime roles and migration owner):

1. **Eligibility & hold verification:** Verify that every candidate record has
   passed its retention window and that zero active legal or billing holds exist
   for the tenant or record scope; abort cleanly on any unknown or active hold.
2. **Encrypted archive & digest read-back:** Export eligible rows (in dependency
   order covering child-to-parent `ON DELETE RESTRICT` graphs) into immutable,
   encrypted cold archive storage with a manifest binding tenant ID, table list,
   cutoff timestamp, row counts, and SHA-256 content digest. Verify archive
   read-back integrity before any destructive step.
3. **Out-of-scope audit receipt:** Commit an append-only purge-authorization
   receipt (recording archive URI/digest, retention policy version, hold-check
   result, and job/operator identity) to an audit record outside the tables
   being purged.
4. **Reviewed bounded purge execution:** Remove only the exact archived batch
   via an explicitly reviewed, audited retention mechanism (such as time-based
   partition detachment or a guarded forward-migrated purge procedure) that
   never relaxes forced tenant RLS or disables immutability guards for runtime
   callers. For `payment_provider_events` and `reconciliation_records`
   (`0048_payment_event_retention.sql`), any post-7-year purge MUST additionally
   preserve webhook deduplication / anti-replay guarantees (for example,
   retaining minimal deduplication keys or enforcing verified webhook timestamp
   age cutoffs prior to any batch removal).

Accepted on 2026-12-07 as a delegated engineering decision under the owner's
explicit delegation to settle the retention and purge architecture for #986.
Actual purge-job code, restricted database role provisioning, archive storage
encryption/KMS configuration, and legal/compliance sign-off remain separate
pre-activation obligations tracked under #986.

## Consequences

- **Positive:** gives #986, #846, and #703 a single unambiguous retention
  contract; preserves `ON DELETE RESTRICT`, forced RLS, and 0048 retention
  guards; prevents ad-hoc deletion scripts from weakening database invariants.
- **Negative:** offboarding requires staged archival rather than a single
  cascading delete, and 7-year financial/audit tables require capacity planning
  and partitioning/archival tooling before high-volume production scale.
- **Follow-ups:** implement the hold registry, encrypted archive exporter,
  restricted retention-purge role, automated purge-job tests, and operator
  runbook/drill under #986; obtain owner legal/compliance sign-off before
  enabling production automated purges.
- **Reversibility:** retention windows and archival storage backends can be
  adjusted via a superseding ADR without weakening historical immutability
  guarantees; once data is purged after archival, recovery comes only from the
  verified cold archive.

## Evidence

- [ADR-0010](0010-enforced-tenant-database-sessions.md): enforced tenant
  database sessions and strict role separation.
- `packages/db/migrations/0007_audit_schema.sql`,
  `packages/db/migrations/0010_ledger_hardening.sql`,
  `packages/db/migrations/0011_finding_schema.sql`,
  `packages/db/migrations/0015_publication_hardening.sql`,
  `packages/db/migrations/0021_security_audit_events.sql`,
  `packages/db/migrations/0022_tenant_row_security.sql`, and
  `packages/db/migrations/0048_payment_event_retention.sql`: existing `ON DELETE
RESTRICT`, append-only/retention triggers, and forced tenant RLS contracts.
- Tracking issues #986, #767, #855, and #978.

## Approval

| Date       | Actor                                              | Action                                                                                                                              |
| ---------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-07 | Engineering agent, under explicit owner delegation | Accepted 90d/7y retention windows, hold precedence, and archive-before-purge restricted-role contract; job/runbook/legal gates open |
