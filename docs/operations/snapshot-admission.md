# Snapshot admission and optional mock execution

This operator/server path joins actual GitHub App acquisition to tenant-checked
PostgreSQL admission. It creates the PullRequest from acquired metadata, records
an immutable full-text CommitSnapshot, admits an idempotent ReviewRun, and records
its versioned changed-area classification before returning admission. Optional
execution calls the configured [persisted mock worker](persisted-mock-execution.md).
It advances #340 (`CTR-E07-F01-T01`), CTR-REQ-001, CTR-REQ-011 and CTR-REQ-018.
Source/protocol fixtures are not evidence of registered Apps, production grants,
deployed integration or the complete M0 outcome. Original specifications remain
unrecovered; this document records the supported engineering contract.

## Authority and prerequisites

An administrator must provision a tenant, repository, installation and the
app-qualified `repository_installation_bindings` grant from migration 0023. The
installation's namespace and numeric GitHub App ID must match the separately
configured App credential. A signed webhook's IDs alone do not establish this
mapping. Running this command with its private key and fixed-tenant database
configuration is a privileged operator action. No public request selects its
tenant, installation or credential. Dashboard OAuth and installation bootstrap
remain separate work.

Apply the complete ordered migration chain with the migration owner (including 0028, 0034 and 0047). The runtime connection
must pass `openTenantDatabase`: non-owner, no bypass/superuser/role memberships,
no schema creation, FORCE RLS with tenant guards, and no global security-audit
access. Grant schema USAGE; SELECT/UPDATE on installations, repositories and
repository_installation_bindings (UPDATE permits row locks); SELECT/INSERT/UPDATE
on pull_requests, commit_snapshots and review_runs; SELECT/INSERT on
review_run_change_areas. The classification grant adds no update, delete or truncate
authority. Execution additionally needs
SELECT/INSERT on review_execution_evidence. Runtime deletion of verified captures
is forbidden even if a broad DELETE grant exists. Provisioning and migrations
require separate authority.

Configure the selected App exactly as described in
[the capture client](../../packages/github-app/SNAPSHOTS.md). Its actual GET/app
identity is verified before installation-token minting. The operator then sets:

```sh
export CTR_SNAPSHOT_TENANT_ID='<trusted tenant UUID>'
export CTR_SNAPSHOT_TENANT_DATABASE_URL='<checked runtime PostgreSQL URL>'
export CTR_SNAPSHOT_DATABASE_SCHEMA=public
pnpm --filter @ctr/worker admit:snapshot review '<internal repository UUID>' 7 '<expected 40-character head SHA>' admit
```

The last argument may be `execute-mock` only with the explicit mock configuration
documented in its runbook. Before writing, the CLI requires the same configured
tenant, schema and database URL for admission and mock execution. It opens and
closes separately checked pools; it does not infer equivalent database identity
from two different URLs. Invalid or absent mock configuration fails before
admission. There is no fallback to migration `DATABASE_URL` or ambient GitHub
tokens. The CLI emits durable identifiers/digests and bounded execution status,
never full text, HTTP response bodies, keys or database diagnostics.

## Capture and commit contract

The database store resolves and locks the current active installation,
app-qualified repository grant and nonarchived repository under checked tenant
RLS. Same-PR admissions and executions take the same transaction advisory lock before
PR/run row locks, preventing retry/execution lock inversion. Admission and verified
execution lock the installation before the repository and binding, matching lifecycle
updates, then recheck the active authority under those locks. Acquisition
runs within that bounded transaction so binding revocation/suspension cannot
race the commit. Network capability is server-owned and fixed to GitHub.com;
caller-supplied transports/origins are unavailable in the production entrypoint.

Acquisition verifies actual App identity and real open/unmerged PR metadata,
captures immutable base/head comparisons and complete text blobs, and rereads
the current PR metadata. Git blob object hashes and the canonical capture digest
are independently verified again at admission. Git refs retain valid Unicode
characters, including Unicode whitespace, while rejecting native Git branch
syntax violations. Ref names are inert metadata; acquisition always uses commit
SHAs. A stale observed head/base, invalid identity, unsupported capture, cancelled
operation or failed commit cannot return successful admission. GitHub may change
after its last read; no cross-service atomicity is claimed.

This worker-compatible profile permits at most 100 files, 512 KiB per decoded
file, 4 MiB total decoded text and 2 MiB per response body. Capture-only supports
up to 300 files; the canonical persisted document is additionally limited to 10 MiB.
Admission also rejects captures whose exact worker input, including duplicated
JSON-escaped text, exceeds 10 MiB before creating a snapshot or run.
Admission deliberately rejects the larger unsupported worker
profile. Removed files have explicit null head contents and are excluded from
head scanning. Binary, malformed, oversized or incomplete acquisition fails.
The admission operation has a 30-second deadline; checked database transactions
have a 60-second ceiling and network requests retain their 10-second deadlines.
Stalled local key-file reads have the capture client's documented limitation.

The PullRequest is upserted using actual acquired title, author and refs; no
preseeded PR or invented metadata is required. Snapshot provenance retains the
versioned canonical capture document, SHA-256 hash, merge base, App namespace,
numeric App identity and internal installation. Migration 0028 recomputes its hash
and checks the stored document against row fields and the actual tenant binding.
It does not retroactively verify legacy snapshots.

After the capture transaction commits, the admission service records
[changed areas](../architecture/changed-areas.md) in a separate checked tenant
transaction using only the persisted run's snapshot paths. It returns no successful
receipt and starts no downstream mock execution or new queue handoff until this
step succeeds. A classification failure can leave a retained snapshot/run; retry
reuses that identity and records or verifies the immutable classification. This is
ordered, retryable composition, not an atomic transaction across both writes.

The natural key remains tenant/repository/PR/head. The first verified capture
wins: retry succeeds only for identical canonical bytes and installation/App
provenance. A different base, repository name, App/install identity or content at
that head is a conflict. A legacy unverified row cannot be upgraded into verified
evidence. Capture timestamps do not participate in the digest. Admission creates
or returns the same stable run without resetting a terminal state. Success is
returned only after the checked database factory confirms COMMIT.

## Local review planning fixture

The [admitted file analysis](../architecture/admitted-file-analysis.md)
fixture uses the internal admission service to plan a synthetic review.
The server API and CLI exclude this operation. Do not grant a deployed
role access to `review_run_file_analysis`. The operational retention and
purge prerequisites in #986 must be satisfied before enabling it.

## Execution, retries and retention

Execution is a subsequent transaction. Before effects or receipt replay, a
verified capture's current repository grant, App/install identity and GitHub IDs
must still match; its installation must be active and repository unarchived.
Locks preserve that check during the bounded mock operation. Legacy explicit
operator mock fixture rows retain the existing worker contract; their acceptance
does not constitute remotely captured evidence.

The worker persists actual private mock results plus sanitized dry-run publication
and returns truthful completed/blocking/failure status. No GitHub publication,
paid provider or production Temporal run is implied. If admission commits and
execution fails or the caller loses its response, retrying the same expected head
reuses its snapshot/run and the executor's receipt contract. A GitHub head change
can instead make recapture fail stale. Never rewrite evidence to force a retry
green, and never interpret a blocking evaluation as a passing review.

Verified captures reject every UPDATE, including provenance removal and legacy
upgrades. Runtime DELETE is denied. A schema owner/superuser may apply an explicit
retention procedure, subject to existing run/receipt foreign keys; operator access
is not evidence that deletion is permitted by policy. The down migration refuses
retained verified captures rather than silently discarding provenance. To roll
back, stop new admissions, retain existing evidence, and revert callers. Schema
downgrade requires an explicit retention disposition for dependent records.

Owned loopback GitHub protocol and real PostgreSQL acceptance tests cover the
joined caller, wrong authority, stale/uncertain outcomes, immutable replay and
suspension after admission. Their execution evidence must be recorded separately;
test source, skipped cases and synthetic credentials do not establish acceptance.

Migration owner compatibility (#1107): migration0028 must run in the normal
migration runner's atomic transaction under the table owner (or a separately
approved migration administrator). It holds exclusive locks on the snapshot and
installation tables while temporarily removing FORCE only for cross-tenant FK
validation, then restores FORCE before commit. Keep the transaction wrapper for
any manual application. The checked tenant credential receives no owner or bypass
authority. This is the existing plain transactional fresh-database migration path;
it does not qualify lock duration or an online rollout on populated production
tables. Plan the maintenance window using the migration guidance in the DB README.

The owner regression uses actual PostgreSQL16, two populated tenants and a
separately authenticated non-owner runtime role. It checks up/down/reapply, policy
and constraint preservation, tenant isolation, both exclusive locks during the
temporary state, and FORCE restoration after deliberate up/down DDL failures.
This does not replace the canonical migration catalog gate. Regenerate and validate
the catalog for the complete ordered chain; do not hand-edit it to claim completion.

See [owner migration evidence](snapshot-migration-owner-evidence.md) for the
original42501 reproduction, the final120-case no-alias PostgreSQL run, and the
remaining integration limits. Runtime integrity tests assert sanitized facade
errors and unchanged rows, then independently verify native SQLSTATE using the
actual restricted service login with explicit tenant-local transactions.
