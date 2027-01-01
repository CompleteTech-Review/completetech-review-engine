# Offline Helm StatefulSet `podManagementPolicy` update-order evidence

`compareHelmStatefulUpdateOrder` is an internal `@ctr/evidence` helper that
compares declared `spec.podManagementPolicy` values on retained `apps/v1`
`StatefulSet` resources across two complete, caller-normalized Helm render
inventories.

## Input contract

- `before` and `after` each supply:
  - `chart` (`name` and `version`),
  - `renderRevision`,
  - `completeness` (`'complete' | 'incomplete' | 'failed'`), and
  - `templates`, each containing a repository-relative `path` and an array of
    normalized `documents`.
- `renderContext` supplies `{ before, after }` identifiers binding the two
  renders to comparable render inputs (for example, the same Helm values
  profile).
- Each document carries `documentIndex`, `apiVersion`, `kind`, `name`, optional
  `namespace`, and optional `spec` (inspected only on `apps/v1` `StatefulSet`
  documents, with optional `podManagementPolicy` and optional `updateStrategy`
  including `type`, `rollingUpdate.partition`, and
  `rollingUpdate.maxUnavailable`).
- Both renders must share the same `chart.name`. Inputs are bounded to 10,000
  templates and 10,000 documents per render, identifiers and relative paths are
  validated, and duplicate template paths or `(templatePath, documentIndex)`
  coordinates within a render are rejected with `invalid normalized input`.

## Comparison semantics

- Only `apps/v1` `StatefulSet` documents are compared; other API versions and
  resource kinds are ignored.
- Resource identity uses `(apiVersion, kind, name, namespace?)`. Moving a
  retained StatefulSet across template paths or document indexes preserves its
  identity, and each transition records both before and after template
  locations. Replacing a StatefulSet under another namespace (or between an
  omitted namespace and an explicit namespace) creates a distinct identity and
  is not reported as a policy change on a retained workload.
- In complete renders, an omitted `spec` or omitted `spec.podManagementPolicy`
  resolves to the documented Kubernetes default of `OrderedReady`, and each
  transition records `defaulted: { before, after }`.
- Effective transitions are reported in both directions:
  - `pod-management-policy-changed-to-parallel` (`OrderedReady` → `Parallel`),
    meaning pod creation and termination during scaling no longer wait for each
    ordinal pod to become `Running` and `Ready` (or completely terminated)
    before launching or terminating the next pod.
  - `pod-management-policy-changed-to-ordered-ready` (`Parallel` →
    `OrderedReady`), meaning pod creation and termination during scaling proceed
    sequentially by ordinal, waiting for each pod to become `Running` and
    `Ready` (or completely terminated) before advancing.
- Changes only to `spec.updateStrategy` (such as switching between
  `RollingUpdate` and `OnDelete`, or changing
  `spec.updateStrategy.rollingUpdate.partition` or `maxUnavailable`) do not
  change `podManagementPolicy` and produce no transitions. Every emitted
  transition explicitly explains both the scaling-order implication and the
  distinction between `spec.podManagementPolicy` (pod creation/deletion order
  during scaling) and `spec.updateStrategy` / `rollingUpdate.partition` (how
  pod template updates roll out across ordinal pods).
- Each transition carries chart provenance (`name`, `beforeVersion`,
  `afterVersion`), render revisions (`before`, `after`), workload identity,
  before/after template locations, prior and current effective policy values,
  defaulted flags, and `evidenceLevel: 'static_tool'`.

## Diagnostics, provenance, and limitations

- Following existing Helm render inventory rules, transitions are emitted only
  when both renders are `complete`. An `incomplete` or `failed` render on either
  side returns no transitions and a `render-unavailable` diagnostic.
- Mismatched `renderContext.before` and `renderContext.after` values return no
  transitions and an `incomparable-render-context` diagnostic.
- Duplicate `apps/v1` `StatefulSet` identities within either render emit
  `ambiguous-statefulset-identity` diagnostics with deterministically sorted
  `sources` and exclude those identities from comparison without suppressing
  unrelated unambiguous workloads.
- Unsupported `spec.podManagementPolicy` values (anything other than omitted,
  `OrderedReady`, or `Parallel`, including case mismatches or non-strings) emit
  `unsupported-pod-management-policy` diagnostics for the affected side(s) and
  do not emit a transition. Only safe identifier strings are echoed in `value`;
  arbitrary objects or malformed strings are omitted.
- All transitions, diagnostics, and results are capped at the `static_tool`
  evidence ceiling, with deterministic sorting across transitions, diagnostics,
  and duplicate source lists.
- This internal helper operates strictly offline on caller-supplied normalized
  inventories. It does not execute Helm, parse raw YAML, verify caller-supplied
  provenance signatures, schedule pods, fetch live cluster state, evaluate
  replica counts or readiness probes, or assert that an outage occurred.
