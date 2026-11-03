# Agent manifest rotation

`agent_manifests` is a global catalog shared by every tenant. A manifest row becomes
immutable as soon as any `agent_configurations`, `review_run_agents` or
`fusion_group_members` row references it. This runbook records how to rotate a manifest
without updating or deleting history.

## Why a manifest is frozen

`prevent_referenced_agent_manifest_mutation` probes the three referencing tables by
`agent_manifest_id` and raises
`agent manifest <id> is referenced and is immutable` on any update or delete. The foreign
keys also use `ON DELETE RESTRICT`. There is no unfreeze path: a manifest that has ever
been used must stay in place so historical runs remain attributable.

## Rotation procedure

1. Draft a new `agent_manifests` row with a new `key`/`version` pair (or a new key), the
   reviewed `document`, its SHA-256 `checksum` and the `created_by` operator. The unique
   `(key, version)` constraint prevents reusing an existing version.
2. Insert the new row. Keep the old row; do not update it.
3. Point new `agent_configurations`, `review_run_agents` and `fusion_group_members` rows
   at the new manifest id.
4. Verify a new review run records the new id and that historical rows still resolve to
   the old id.
5. Do not delete the old row while any reference exists. Retention and purge are a
   separate owner/legal decision; see issue #986 and the retention policy.

If an update or delete is attempted on a referenced row, the trigger fails closed. Treat
that error as expected and rotate to a new row instead of disabling the trigger.

## Indexes

The immutability trigger probes and the `ON DELETE RESTRICT` checks use the indexes
created in `packages/db/migrations/0011_finding_schema.sql`:

- `agent_configurations_agent_manifest_idx`
- `review_run_agents_agent_manifest_idx`
- `fusion_group_members_agent_manifest_idx`

Each index leads with `agent_manifest_id`. A migration test asserts that all three exist
and keep that leading column, so a future schema change cannot silently reintroduce the
sequential scans.

## Stage values

`review_run_agents.stage` is free-form `text` with a non-empty `CHECK`. Per-stage
analytics currently rely on application convention rather than a database enum. When
stage analytics land, add a `CHECK`/enum in a new migration (or normalize in the
application) instead of assuming a fixed set today.
