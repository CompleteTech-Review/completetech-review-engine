# Offline label conflict handoff

`prepareLabelConflictHandoff` bridges `planLabelAdditions` and `planObjectDiff`
before a mixed object plan is passed to `driveProjectPartialWriteReceipt`.
Because `planObjectDiff` classifies any existing object with a changed digest as
`update` and `driveProjectPartialWriteReceipt` accepts `update` entries, handing
a mixed diff straight to the paced driver would downgrade a conflicting label
into an ordinary update instead of refusing to overwrite it.

## Behavior

1. Snapshots the caller-supplied `approved` list and complete `InventorySnapshot`
   once into detached plain records without mutating inputs, so both
   `planObjectDiff` and `planLabelAdditions` evaluate against the exact same
   complete repository inventory.
2. Runs `planObjectDiff` for the full approved plan (`label:`, `milestone:`,
   `issue:`, `sub_issue:`, and `blocked_by:` keys), enforcing repository
   matching, `complete: true`, non-empty approved input, valid keys/digests/IDs,
   and unique keys and observed IDs across the entire inventory.
3. Evaluates every approved `label:*` entry in approved order with
   `planLabelAdditions` against that same snapshotted inventory.
4. When any label proposal has `status: 'review'`, returns
   `{ status: 'unresolved', repository, labelProposals, unresolvedConflicts, plan: [] }`
   before releasing any executable entries. No writes can be dispatched from an
   unresolved handoff, and `driveProjectPartialWriteReceipt` also rejects an
   empty `plan`.
5. When no label conflicts exist, returns
   `{ status: 'ready', repository, labelProposals, unresolvedConflicts: [], plan }`
   preserving the exact approved order:
   - Missing labels (`status: 'create'`) become `{ action: 'create' }` entries.
   - Matching labels (`status: 'reused'`) become `{ action: 'no_op', id }`
     entries so `driveProjectPartialWriteReceipt` verifies them via `readBack`
     without dispatching a write.
   - Non-label objects (`milestone:`, `issue:`, `sub_issue:`, `blocked_by:`) keep
     their `create`, `update`, or `no_op` diff actions.
   - No `label:*` entry in `plan` can ever have `action: 'update'`.
6. Once a repository label is reconciled to match the approved digest, a
   refreshed complete inventory yields `status: 'ready'` and permits paced
   execution. On replay—either from durable receipt evidence or from a refreshed
   post-write inventory—a verified label is classified as `reused` / `no_op` and
   is never recreated. If a label later drifts in the repository, subsequent
   handoffs report it as an unresolved `review` conflict rather than an update.

## Offline boundary and non-goals

This module is a private offline planner helper
(`packages/planner/src/planner-label-conflict-handoff.ts`). It does not:

- perform GitHub API reads or writes,
- fetch or verify the freshness or completeness of repository inventories,
- authenticate approval or change authorization boundaries,
- resolve label conflicts automatically, or
- coordinate live secondary rate limits, durable storage, or concurrent callers.

Callers remain responsible for establishing approval, obtaining a current
complete repository inventory, gating writes on `status === 'ready'`, persisting
receipt evidence durably, and supplying live GitHub transport and pacing policy.

## Focused verification

```sh
pnpm --filter @ctr/planner exec vitest run test/planner-label-conflict-handoff.test.ts --maxWorkers=1
```
