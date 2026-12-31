# Velero restore hook namespace fit

`reviewVeleroRestoreHookNamespaceFit` in
`packages/evidence/src/velero-restore-hook-namespace-fit.ts` compares retained
hooks for one proposed restore. For example, a hook selects Deployment
`blue/api` and the restore maps `blue` to `green`. If selection uses the
destination namespace, a hook still restricted to `blue` loses that match.
Changing the selector to `green`, retaining an explicit `blue` to `blue`
mapping, or selecting on the source namespace preserves the match.

## Caller-supplied facts

- Supply the workloads for one restore, including possible destination occupants
  with no hooks. Each source object has a unique (kind, namespace, name) and
  restore selection of `included`, `excluded` or `unknown`. Only namespace can
  change. The caller binds the inventory and mappings to the same restore.
- Supply explicit source and destination namespace pairs, including identity
  mappings. Set `mappingsComplete` only when the mapping evidence is complete.
  Missing entries have no default. Multiple destinations for one source are
  ambiguous. Two possible occupants with the same destination kind, namespace
  and name create a collision, even if one has no hooks.
- Pair the baseline and current declarations of each retained hook by stable
  `id` within its workload. Names may repeat. The baseline describes selection
  of the original source object. Supply the current `selectionPhase` as
  `source`, `destination` or `unknown` based on independent evidence.
- Both selectors give the complete set of exact namespace matches and the
  result of all other criteria for that object (`match`, `no-match` or
  `unknown`). An empty set selects nothing. Use `null` for an unresolved or
  incomplete set. Order and repeated entries have no effect.

## Interpretation

An explicitly excluded workload reports `excluded` and cannot occupy a
destination. Otherwise, unknown inclusion, phase or selector facts, incomplete
or missing mappings, ambiguous destinations and collisions produce `unknown`
with sorted reasons. A missing, ambiguous or incomplete mapping leaves the
destination null. A collision retains the declared destination for inspection.

With complete facts, a baseline miss reports `not-previously-selected`.
A continuing match reports `matches`. A miss reports `lost-selection` only
when the namespace changes, selection uses the destination, the namespace
sets are equal and all other criteria still match. A changed selector that
misses or a failure of other criteria reports `other-mismatch`.

Results sort by source kind, namespace, name and hook ID. They copy file and
line coordinates separately for the source object, the mapping that supplies
the destination, and both hook declarations. The checker accepts up to 1,000
workloads, 1,000 mapping pairs, 10,000 retained hooks overall and 1,000
namespace entries per selector (20,000 across both sides of all hooks before
deduplication). Identifiers and relative file paths use the
[restore hook budget](velero-restore-hook-budget.md) limits of 128 and 256
characters. Lines are positive safe integers. Sparse arrays, duplicate object
identities, mapping pairs or hook IDs within a workload, malformed fields and
oversized inputs throw `invalid normalized input`.

## Evidence and unsupported cases

This internal helper uses the hook budget's `static_tool` ceiling for the
declaration comparison and sets `observedRestoreFailure` to false.
[RecoveryGuard findings](recovery-guard-review.md) without CI remain capped at
`model_inferred`. The helper has no package export, sandbox, manifest or UI
integration. It authenticates no caller facts, runs no hooks and makes no
cluster calls. It provides no evidence that a restore ran, succeeded or failed.

The caller must resolve raw Velero defaults, wildcards, label and resource
filters, and controller ordering or supply unknown facts. Added or removed
hooks, cluster-scoped objects, object renames, cross-restore comparisons and
prior remappings require separate analysis.
