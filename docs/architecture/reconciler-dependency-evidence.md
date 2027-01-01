# Offline reconciler dependency evidence binding

`scripts/reconciler_dependency_evidence.py` connects native issue graph
comparison (`scripts/reconciler_graph_drift.py:compare_issue_graph`) to the
blocker state evidence used to assess a single dependent item.

It is strictly offline and read-only. It performs no live GitHub reads,
acceptance inference, write operations, snapshot aggregation, or CLI changes,
and never copies issue bodies into diagnostics.

## Required evidence before using blocker states

A blocker state (`open` or `closed`) is only bound and marked `usable: true`
when all of the following hold for the dependent item:

1. **Verified graph capture**: `compare_issue_graph(manifest, capture)` returns
   `status: "verified"` with complete pagination, no foreign targets, no
   ambiguous bindings, and no unmapped manifest keys.
2. **Exact manifest identity**: each manifest `blocked_by` key resolves
   unambiguously via `ctr-key` markers to a single issue number in the capture.
   State rows must carry that exact `issue` number and, when present, the
   matching manifest `key`.
3. **Matching repository**: each state row carries the expected `repository`
   (from `capture.repository` or `manifest.defaults.org/repo`).
4. **Matching observation**: when `expected_observation_id` or
   `capture.observation_id` is present, each state row must carry the same
   `observation_id`.
5. **Complete, fresh, consistent state**: each row is complete (`complete` is
   not `false` and pagination has no next page), has a finite `observed_at`
   within `[now - max_age_seconds, now]`, has a state in `{"open", "closed"}`,
   and does not contradict other rows for the same blocker.

When any check fails, the affected blocker is marked `unknown` with a bounded
diagnostic reason. A verified edge set with swapped issue numbers, a wrong
repository, or a mismatched observation therefore yields `graph_status:
"verified"`, `state_status: "unknown"`, and `usable: false`.

## Separation of graph differences and unknown state

The result keeps confirmed graph differences (`graph_differences` from
`compare_issue_graph`) separate from blocker state bindings (`blocker_states`,
`blocker_evidence`, `state_status`). `acceptance` is always `"unknown"`.
Diagnostics and graph difference lists are capped at `max_diagnostics` (default
`64`) with truncation flags and control-character stripping.

## Offline limits

This helper operates only on caller-supplied synthetic captures and state
rows. Live REST/GraphQL collection, pagination proofs, dedicated GitHub App
identity, readiness/label writes, snapshot aggregation, and end-to-end
qualification remain open for the reconciler owner.

## Offline test

```bash
python3 -B -m unittest scripts/tests/test_reconciler_dependency_evidence.py
```
