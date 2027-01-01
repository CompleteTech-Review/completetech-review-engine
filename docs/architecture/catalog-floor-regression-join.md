# Catalog floors and manifest regressions for one candidate

For #748 and #828, `joinCatalogFloorRegression` in
`packages/evaluation/src/catalog-floor-regression-join.ts` combines the
[catalog floor report](../evaluation/catalog-floor-coverage.md) and the
[manifest regression matrix](../evaluation/manifest-regression-matrix.md)
for one synthetic release candidate. It runs offline.

## How evidence is matched

Supply a release candidate label, one mapping per canonical catalog entry,
the available floors and measurements, and a matrix for the changed manifests
with an explicit regression policy. The caller establishes the origin and
scope of all inputs. The label identifies this snapshot but cannot authenticate
the evidence.

- Each mapping names a unique catalog key, manifest key and runtime agent ID.
  The keys can differ. The join uses their explicit association and returns
  all 30 entries in catalog order.
- The candidate manifest version identifies the declaration. The agent version
  identifies the runtime release and must match the measurement's
  `specialistRevision`. A baseline can have its own bound runtime version.
- The mapping associates the measured `corpusRevision` with the receipt
  `corpusDigest`. Within a candidate, a revision must identify a single digest.
  Both receipts in a pair must use that digest. When a candidate receipt and
  measurement are both present, their true positive, false positive and false
  negative counts must agree.
- The matrix validates recorded evidence and applies the caller's policy.
  The join checks identities and revisions even if conformance is missing.
  Conflicting mappings, duplicate bindings, unexpected manifest keys, mismatched
  revisions or counts, and a matrix that cannot produce entries reject the join.

## Reading the report

Each row retains the floor report's status and scores. A changed manifest
also has a regression entry. Unchanged manifests have `regression: null`.
Missing conformance yields `missing_evidence` on the changed entry. A missing
measurement stays missing even when a receipt exists. An incomplete candidate
receipt cannot support measured counts. Without those counts the floor reports
`missing_measurement` and an otherwise valid pair reports `not_comparable`.
A floor targeting another revision remains `incomparable_revision` when a
measurement is present.

The synthetic test illustrates why `floorSummary` and `matrixStatus` stay
separate. With test-only precision and recall floors of 80% and a maximum
precision decline of five percentage points, the two changed agents differ.

| Precision change | Floor status       | Regression status |
| ---------------- | ------------------ | ----------------- |
| 60% to 70%       | `below_target`     | `passed`          |
| 100% to 90%      | `measured_success` | `regressed`       |

The report makes no combined pass or launch decision. It supplies no production
targets, runs no agents, and leaves [registry conformance](agent-manifest-conformance.md)
and required CI checks unchanged. Real floor evidence and required-check settings
remain with the evaluation and platform owners.
