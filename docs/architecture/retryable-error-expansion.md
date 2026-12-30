# Retryable error expansion

`compareRetryableErrorExpansion` is an internal `@ctr/evidence` helper for
ResilienceGuard review of caller-supplied retry configuration. It detects when
an existing retry policy newly adds a caller-classified `permanent` error code
to its `retryOn` list.

## Supported subset

- Matches existing policies across `before` and `after` snapshots by exact
  normalized identity `(repository, policyId)`. Source `revision`, `path`, and
  `line` may change between snapshots.
- Compares explicit `retryOn` error code lists exactly and case-sensitively
  against an explicit versioned error taxonomy (`taxonomyId`, `version`,
  `complete`, `entries`).
- Deduplicates duplicate error codes within a policy's `retryOn` list so each
  `(repository, policyId, errorCode)` pair is reported at most once.
- Reports:
  - `regression` when a comparable snapshot shows a `permanent` error newly
    added to an existing policy's `retryOn` list;
  - `preexisting-violation` when a `permanent` error was already present in
    `before.retryOn`;
  - `transient-addition` when a `transient` error is newly added (unchanged
    transient entries produce no diagnostic);
  - `unresolved` (`unclassified-error`) when an error code is missing from the
    complete taxonomy or explicitly classified as `unclassified`;
  - `inconclusive` when the taxonomy revision differs (`taxonomy-mismatch`),
    either snapshot or taxonomy is incomplete (`incomplete-snapshot`,
    `incomplete-taxonomy`), or `retryOn` is omitted (`incomplete-policy-config`).
- Rejects malformed shapes, duplicate taxonomy codes, duplicate policy
  identities, conflicting classifications claiming the same `(taxonomyId,
version)`, mismatched `source.repository`, and inputs exceeding 1,000
  policies, taxonomy entries, or total `retryOn` entries with a generic error.
- Produces deterministically sorted diagnostics without mutating inputs, with
  `evidenceLevel: 'static_tool'` and `validatorVersion`.

## Limitations

- This helper reviews supplied, caller-normalized configuration only. It does
  not choose error classifications, infer retry defaults, inspect source files,
  alter worker retry behavior, or invoke providers.
- Only existing policies present in both `before` and `after` snapshots are
  compared; newly added or removed policies are out of scope.
- `static_tool` is the evidence ceiling for these offline checks; it does not
  imply that tests, drills, fault injection, or load tests ran.
- The helper is internal to `@ctr/evidence` and is not exported from the
  package entry point or wired to the tool-pack sandbox, manifests, or UI.
  Callers remain responsible for authenticating and binding normalized snapshots
  and taxonomy revisions.
