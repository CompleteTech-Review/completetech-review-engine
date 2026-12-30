# Offline native issue graph drift comparison

`scripts/reconciler_graph_drift.py` extends offline drift detection beyond
Project view settings (`scripts/planning_view_drift.py`) by comparing the
approved manifest's `parent` (hierarchy) and `blocked_by` (dependency)
relationships against a supplied native issue graph snapshot.

It reuses `load_manifest`, `ManifestError`, `marker_key` and `marker_keys` from
`scripts/ctr_plan.py`. It performs no network calls, label writes, comments or
sync CLI changes, and never copies issue bodies into diagnostics.

## CLI usage

```bash
python3 scripts/reconciler_graph_drift.py planning/manifest.yaml capture.json
```

The command emits deterministic, ASCII-safe JSON and exits `0` for `verified`,
`1` for `drift` or `unverified`, and `2` for invalid input or read errors.

## Input contract

- `manifest`: a YAML or JSON manifest with unique item `key` strings, optional
  `parent` key strings and `blocked_by` key lists. Unknown references are
  rejected.
- `capture`: a JSON object with a required boolean `complete` flag and an
  `issues` list. Each issue has a positive integer `number`, an optional `body`
  (parsed only with `ctr_plan.marker_keys` / `ctr_plan.marker_key`), `parent`
  (`null`, positive integer, or `{ "number": N, "repository": "org/repo" }`)
  and `blocked_by` (list of targets in the same format).
- Optional pagination metadata (`page_info` / `pagination` with `hasNextPage`
  or `has_next_page`, or per-issue `parent_complete`, `parent_page_info`,
  `blocked_by_complete`, `blocked_by_page_info`) is checked so incomplete reads
  are surfaced even when `complete` is erroneously `true`.

## Diagnostic separation

The result separates confirmed differences from uncertainty:

- `hierarchy`: `{ "missing": [...], "unexpected": [...] }` with directed
  `{ "child", "parent" }` edges.
- `dependencies`: `{ "missing": [...], "unexpected": [...] }` with directed
  `{ "issue", "blocked_by" }` edges.
- `incomplete_reads`: capture-level or per-issue omitted/incomplete relationship
  reads or unfinished pagination.
- `foreign_targets`: observed edges from uniquely bound manifest issues that
  point to another repository, an issue missing from the capture, an issue
  without a `ctr-key` marker, or a key absent from the manifest.
- `ambiguous_bindings`: duplicate issue numbers, issues carrying multiple
  distinct `ctr-key` markers, or manifest keys bound to multiple issue numbers.
- `unmapped_manifest_keys`: manifest keys without an unambiguous observed issue
  number.

Every list is sorted deterministically, and a `summary` object reports counts.
A `reversed` edge appears as both a missing expected edge and an unexpected
observed edge with direction preserved. Missing edges are withheld whenever
capture-level or endpoint-level reads are incomplete or bindings are ambiguous
or unmapped.

## Verification status

- `verified`: complete, unambiguous reads with no foreign targets, no unmapped
  manifest keys, and zero missing or unexpected edges.
- `drift`: complete, unambiguous reads with at least one confirmed missing or
  unexpected hierarchy or dependency edge.
- `unverified`: any incomplete read, foreign target, ambiguous binding or
  unmapped manifest key. Uncertainty never yields `verified`.

## Offline limits

This module validates only a caller-supplied offline snapshot. Live REST and
GraphQL collection, pagination proof, dedicated GitHub App authentication,
label writes (`triage:reconcile`), report comments, and repair with read-back
remain outside this module and open for the reconciler owner.

## Offline test

```bash
python3 -B -m unittest scripts/tests/test_reconciler_graph_drift.py
```
