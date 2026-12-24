# Trusted V1 manifest record store

This is a bounded internal record store for the replacement V1 schema, not original
§6A recovery, authorization, reference resolution, or evidence of an executable agent.
The trusted composition root provisions a global catalog pool, fixed schema and text
registrar; manifest input supplies none of those. The store does not own or close the
external pool and creates no grants. The registration role needs SELECT, INSERT and
UPDATE on at least one column for `FOR SHARE` (for example, UPDATE on `id`); provision
and qualify the minimum capability separately. A type or this API is not a database
security boundary.

Only exact key/version is supported. Both input and rows are V1 validated and detached;
key, version and name must agree and the checksum must match. New records use the
versioned domain and canonical encoding in the reviewed issue 788 contract. Matching
legacy checksums do not establish historical provenance; nonmatching rows fail closed
and are not rewritten. Same verified content converges, differing verified content
conflicts. Registration locks the selected row through commit; privileged direct SQL
can still alter an unreferenced row later. Executable rubric, preset, workflow and output resolution remain separate work.

The store assumes a responding driver. It awaits actual rollback on failure and
attempts to discard uncertain sessions, and returns unavailable on ambiguous commit;
it does not promise bounded checkout, driver drainage or cancellation. No public HTTP,
production grant, provider permission, legacy mock replacement or full issue 788/419
acceptance follows. Original §6A remains unavailable. Base 7fc was accepted after all
five push workflows, eight CI jobs and fresh artifact checks passed (comment 6895827447);
this registry source remains unqualified.

## Trusted run binding and retention

`bindAgentManifestToRun` is a server-side capability for an already authorized run.
Its tenant ID and run ID must come from verified server authority, and it must run
inside the matching `openTenantDatabase` transaction. The caller must propagate any
error so the transaction rolls back, and commit before executing an agent. A retry
of the same tenant, run, manifest and stage returns the same run-agent ID, including
a matching legacy-key row. Trusted binders and direct inserts serialize on a
per-tenant/run transaction lock. New duplicate unconfigured bindings are rejected;
multiple matching historical rows fail closed. This path creates a pending binding without a
configuration or fusion group; it does not admit a model, resolve references, authorize a user, or execute a review.

Binding transactions, manifest-bearing invocation inserts and catalog mutations must
use READ COMMITTED isolation;
the database rejects stale-snapshot isolation for these writes. The function
validates a catalog load, creates the tenant-scoped binding, and reads
and verifies the catalog again before commit. Migration 0055 locks the catalog row
while recording a permanent global retention marker in the same transaction as the
binding or direct model invocation. Every non-null invocation manifest is retained,
even when its run is null. A changed or unverified record fails closed; rollback
removes both the binding and its marker. Once committed, the marker survives deletion of run rows,
the marker itself rejects updates, deletion and truncation, and the database rejects
catalog updates or deletion even when the catalog writer cannot see tenant rows. Run-agent identity fields cannot be changed after insertion.
Historical run-agent and model-invocation rows present during migration are retained;
already deleted history cannot be recovered. Retention does not preserve the deleted
run itself.

The migration takes an exclusive lock while backfilling and briefly changes FORCE
RLS within its transaction, restoring it before commit. The table owner must run it.
The checked tenant role needs SELECT and UPDATE on `review_runs`, and SELECT, INSERT
and UPDATE on `review_run_agents`, for run binding.
Its two security-definer functions are trigger-only with public execution revoked
and reject attachment outside their owning schema. The tenant role must have no
direct rights to the global catalog or retention table.
Provision the trusted catalog pool separately. The down migration refuses to run
while any retention marker exists, preserving the permanent guarantee. A rollback
is supported only before a manifest is retained.

The catalog load uses a separate connection while the tenant transaction holds a row
lock. Provision enough pool capacity and transaction time for both. The registry
still assumes a responding driver and does not guarantee cancellation or bounded
checkout. This source-level binding does not replace the current mock pipeline or
establish the complete specialist runtime, production deployment, reference
resolution, original §6A recovery, or parent acceptance.
