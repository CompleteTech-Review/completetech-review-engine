# Offline manifest regression matrix

`evaluateManifestRegressionMatrix` aggregates evidence for a caller supplied set
of changed specialist catalog keys. It performs no network or database access.
The caller must authenticate the changed key list, candidate manifest inventory,
conformance outcomes, receipts and independent bindings before calling it.

For each changed key, supply exactly one candidate manifest version, conformance
outcome, baseline/candidate receipt pair and independent binding. The binding
records the expected agent and versions, both canonical receipt digests, and the
candidate provenance digest. Receipt configurations must name the requested
agent and the independently attributed agent releases. Manifest revision and
agent release are distinct: candidate provenance binds the requested manifest
revision, while recorded configuration binds the agent and its runtime setup. A
missing or duplicate record, mismatch,
invalid evidence, failed conformance or unexpected key makes the matrix fail.
The result distinguishes `regressed`, `not_comparable`, `missing_evidence` and
`conformance_failed`; only a `passed` comparison for every changed key passes the
matrix. The caller supplies the precision regression policy explicitly.

Before comparing pairs, the matrix validates all referenced receipts through the
same recorded-reference checks used by `groupedReceiptReport`. This verifies
retained case evidence, the evidence digest, completed totals and run identity
consistency, including when callers have recomputed the matrix's outer receipt
bindings. Validation is bounded: the matrix accepts at most 1,000 changed keys,
so its two receipts per key stay below the grouped report's 10,000-input limit.
Each pair needs distinct run IDs; a pair that reuses one run ID is
`missing_evidence`, and conflicting reuse fails. Reordering
cases does not change the evidence check because case results are canonicalized
by case ID.

The aggregator calls the existing `comparePrecision` unchanged. That comparator
requires equal corpus and configuration digests, valid recorded configuration
digests, matching runner versions and completed outcomes. A manifest revision
change can pass only when both receipts satisfy those identical configuration
requirements; a configuration difference is `not_comparable`. A supplied
provenance digest and attribution can bind a candidate to a claimed manifest
version, but cannot provide evaluation receipts for versions that were never
recorded. This offline report does not
authenticate any input, prove that the named agent executed, or certify an
unrecorded manifest version. CI required-check settings and regression thresholds
remain separate owner-controlled decisions.
