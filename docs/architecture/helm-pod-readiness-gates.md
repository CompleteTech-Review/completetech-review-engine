# Helm pod readiness gates comparison

`compareHelmPodReadinessGates` compares two caller-normalized Helm renders for
retained workload pod templates that newly introduce unmatched
`readinessGates` condition types relative to complete, caller-provided producer
inventories.

## Rules and conservative handling

- **Complete revision-bound producer inventories required:** both `before` and
  `after` renders require a complete producer inventory whose
  `renderRevision` (and every individual producer entry's `renderRevision`)
  matches the corresponding render's `renderRevision`. Missing, incomplete,
  unavailable, or revision-mismatched inventories produce deterministic
  diagnostics and an `inconclusive` result with no findings.
- **Unresolved selectors:** any workload document or producer entry with
  `selectorResolved: false` produces an `unresolved-workload-selector`
  diagnostic and marks the comparison `inconclusive` with no findings.
- **Unavailable renders:** if either render has `completeness` set to
  `'incomplete'` or `'failed'`, the comparator returns `status: 'inconclusive'`
  with `render-unavailable` diagnostics and no findings.
- **Newly unmatched condition types:** for retained, unambiguous workloads
  paired by `(namespace, kind, name)`:
  - A condition type newly added on `after` with no matching declared producer
    in `afterProducers` emits `newly-unmatched-readiness-gate` with
    `reason: 'added-without-producer'`.
  - A condition type that was declared and matched in `before`, remains
    declared in `after`, and has no matching declared producer in
    `afterProducers` emits `newly-unmatched-readiness-gate` with
    `reason: 'producer-removed'`.
  - Removing one of several producers for the same condition type is not
    reported when at least one producer remains associated with that workload
    and revision.
  - Pre-existing unmatched condition types are not reported.
- **Namespace scoping and duplicate workloads:** producer associations are
  scoped to `(namespace, kind, name)`, so identical workload names in different
  namespaces do not satisfy each other. Duplicate workload identities on either
  side emit `ambiguous-workload` diagnostics with sorted locations and suppress
  comparison for that workload.
- **Evidence ceiling and wording:** all outputs carry `static_tool` as their
  evidence ceiling. Diagnostics report declared association mismatches only and
  never assert whether pods actually become ready.
- **Bounds and determinism:** `HELM_POD_READINESS_GATES_LIMITS` bounds
  templates, total documents, readiness gates per workload, producer entries,
  condition types per producer, findings, and diagnostics. Invalid normalized
  inputs throw `invalid normalized input`; output overflow throws
  `resource limit`. Findings and diagnostics are sorted deterministically.

## Limitations

- This helper is internal and strictly offline: it does not run Helm, contact a
  cluster, inspect live pod conditions, or verify that a controller actually
  writes readiness gate statuses at runtime.
- It operates only on caller-normalized workload templates and caller-provided
  producer inventories.
