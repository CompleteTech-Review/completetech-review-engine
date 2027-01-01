# DeepEval metric evidence reference integrity

`assessModelGuardDeepEvalMetrics` groups normalized DeepEval observations and
caller-authorized associations by `caseId`, `evaluatorRevision`, and `metricId`,
then delegates finding promotion and reference deduplication to
`assessModelGuardCi`, which does not retain those metric identities.

To prevent a single opaque `evidenceRef` from being claimed across incompatible
metric verdicts, the adapter validates every association before grouping and
promotion. Each `evidenceRef` in a snapshot must map to at most one exact
binding tuple:

- `caseId`
- `evaluatorRevision`
- `metricId`
- `direction`
- `threshold`
- `findingId`
- `source`

If the same `evidenceRef` appears with any differing field in that tuple—even
for an unrelated finding, a different evaluator revision, a different threshold
direction, or a different evidence source—the snapshot is rejected with
`ModelGuard metric evidence reference conflict` before `assessModelGuardCi`
runs. The check is order-independent.

Existing handling of ambiguous duplicate associations for the same metric
identity is preserved: repeated associations for one metric key that do not
introduce a conflicting `evidenceRef` binding remain skipped rather than
throwing. Stronger prior evidence levels continue to survive, and empty or
incomplete snapshots remain reported through `card` and `summary`.

This is a local, offline contract check over caller-supplied associations. It
does not execute DeepEval, access customer credentials, authenticate the caller's
trust decision, or verify that distinct opaque references point to distinct
underlying CI artifacts. Live customer CI integration, upload authentication, and
the owner decision on the results-only ModelGuard contract remain open.
