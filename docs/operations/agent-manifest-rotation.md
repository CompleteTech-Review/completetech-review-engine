# Agent manifest rotation

`agent_manifests` is a global catalog shared by every tenant. A manifest row becomes
immutable while any `agent_configurations`, `review_run_agents`, `fusion_group_members`,
`findings`, `finding_votes` or `model_invocations` row references it. Once a run
agent or direct model invocation uses it, migration 0055 permanently retains the version even if the originating row is deleted. This runbook records
how to rotate a manifest without updating or deleting history.

## Why a manifest is frozen

`prevent_referenced_agent_manifest_mutation` probes six referencing tables by
`agent_manifest_id` and raises
`agent manifest <id> is referenced and is immutable` on any update or delete. The foreign
keys also use `ON DELETE RESTRICT`. There is no unfreeze path while a reference exists: a
manifest that is still referenced must stay in place so historical runs, findings, votes
and model invocations remain attributable. A review run can cascade to its run agents and
fusion groups, but other references may remain; do not rely on a cascade to unfreeze a
manifest. Migration 0055 adds a durable global marker for every committed run-agent
binding or model invocation and backfills existing rows of both kinds. Catalog
mutation, run-agent writes and manifest-bearing invocation inserts require READ
COMMITTED isolation. The down migration refuses to discard markers.

## Rotation procedure

1. Draft a new `agent_manifests` row with a new `key`/`version` pair (or a new key), a
   non-empty `name`, the reviewed `document`, its SHA-256 `checksum` and the `created_by`
   operator. The unique `(key, version)` constraint prevents reusing an existing version.
2. Insert the new row. Keep the old row; do not update it.
3. Point new `agent_configurations`, `review_run_agents` and `fusion_group_members` rows
   at the new manifest id.
4. Verify a new review run records the new id and that historical rows still resolve to
   the old id.
5. Do not delete a version used by a run; the permanent marker prevents it. For
   other versions, do not delete the old row while any reference exists. Retention
   and purge are a separate owner/legal decision; see issue #986 and the retention section in
   [finding provenance](../architecture/finding-provenance.md#retention).

If an update or delete is attempted on a referenced row, the trigger fails closed. Treat
that error as expected and rotate to a new row instead of disabling the trigger.

## Indexes

The immutability trigger probes and the `ON DELETE RESTRICT` checks use the indexes
created in `packages/db/migrations/0011_finding_schema.sql`:

- `agent_configurations_agent_manifest_idx` on `agent_configurations`
- `review_run_agents_agent_manifest_idx` on `review_run_agents`
- `fusion_group_members_agent_manifest_idx` on `fusion_group_members`
- `findings_agent_manifest_idx` on `findings`
- `finding_votes_agent_manifest_idx` on `finding_votes`
- `model_invocations_agent_manifest_idx` on `model_invocations`

Each index leads with `agent_manifest_id`. The #928 audit specifically called out the
first three tables; the other three are part of the same trigger probe. A migration test
asserts that all six indexes exist, belong to the expected table and keep
`agent_manifest_id` as the leading column, so a future schema change cannot silently
reintroduce the sequential scans.

## Stage values

`review_run_agents.stage` is free-form `text` with a non-empty `CHECK`. Per-stage
analytics currently rely on application convention rather than a database enum. When
stage analytics land, add a `CHECK`/enum in a new migration (or normalize in the
application) instead of assuming a fixed set today.
