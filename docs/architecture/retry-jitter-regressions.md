# Retry jitter regressions

`compareRetryJitterRegressions` compares explicitly normalized jitter settings
for retained retry policies between a base and head revision. Policy identity is
`(repository, policyId)`; source revision, path and line are locations and may
move between revisions. Each diagnostic carries both `baseSource` and
`headSource` coordinates.

A policy is compared only when it exists in both inventories with the same
`(repository, policyId)` and has multiple attempts at both revisions (finite
`maxAttempts > 1` or explicit `null` for unbounded retries). Single-attempt
policies and policies present in only one revision are skipped.

Distinct statuses separate changes without prescribing defaults:

- `jitter-disabled`: explicit change from enabled randomization to disabled.
- `strategy-changed`: explicit change between two enabled strategies (`full`,
  `equal`, `decorrelated`, or `custom`).
- `jitter-enabled`: explicit change from disabled to enabled randomization.
- `inconclusive`: emitted with a reason when records conflict for the same
  identity (`conflicting-records`), either inventory is marked incomplete
  (`incomplete-inventory`), attempt counts are omitted (`missing-attempt-count`),
  or jitter settings are omitted (`missing-setting`).

Unchanged enabled or disabled settings produce no diagnostic. Policies with the
same `policyId` in different repositories are never matched. Duplicate records
for the same `(repository, policyId)` that agree on `maxAttempts` and `jitter`
are deterministically collapsed by source order; conflicting records produce
`inconclusive` with `conflicting-records`.

## Input assumptions and limits

- Callers supply bounded (`<= 1,000` policies per inventory), authenticated,
  explicitly normalized records bound to the intended repository and revisions.
- Malformed values, invalid paths or strategy names, `{ enabled: false }` paired
  with a strategy, and oversized inventories throw `'invalid normalized input'`.
- This helper does not infer defaults from frameworks, inspect source files,
  estimate incident probability, execute random delays, mutate inputs, or claim
  runtime tests, drills, load tests or CI results.
- Results are deterministically ordered by `(repository, policyId)` and carry a
  `static_tool` evidence level ceiling.
- The module is internal to `@ctr/evidence` and does not change shared exports,
  manifests or UI.
