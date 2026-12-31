# Restic dimensions evaluation corpus v1

Synthetic RecoveryGuard fixture corpus for replaying normalized restic
retention grouping dimension changes through `reviewResticGroupingDrift`
independently of keep counts.

No real repositories, repository URLs, credentials, or backup operations are
used. All labels in `corpus.json` are authored independently of the checker
output.

## Labels

Each case in `corpus.json` specifies:

- `id`: Stable case identifier.
- `category`:
  - `determinate`: Included in precision and recall scoring.
  - `unknown`: Reported separately and excluded from determinate precision and
    recall scoring.
- `input`: Normalized `{ base, head }` inventories passed directly to
  `reviewResticGroupingDrift`.
- `expectedComparisons`: Exact expected comparison records, including
  `(repository, policyId)`, `status`, canonical sorted `baseDimensions` and
  `headDimensions` (omitted when unknown), `removedDimensions`,
  `addedDimensions`, retained `baseSource` and `headSource` positions,
  `uncertaintyReasons`, and `evidenceLevel` (`model_inferred`).
- `expectedFindings`: Exact expected non-`unchanged` finding records (without
  prose `summary`), including `kind`, dimensions, source positions,
  `uncertaintyReasons`, and `evidenceLevel`.

### Included cases

| Case ID | Category | Expected result |
| --- | --- | --- |
| `add-tags` | `determinate` | `changed` (`addedDimensions: ["tags"]`) |
| `drop-paths` | `determinate` | `changed` (`removedDimensions: ["paths"]`) |
| `replace-host-grouping` | `determinate` | `changed` (`removedDimensions: ["host"]`, `addedDimensions: ["tags"]`) |
| `reordered-repeated-dimensions` | `determinate` | `unchanged` (canonicalized to `["host", "paths", "tags"]`, no finding) |
| `matching-policy-id-cross-repository` | `determinate` | `repo-beta/shared-daily`: `changed` (`removedDimensions: ["paths"]`); `repo-gamma/shared-daily`: `unchanged` |
| `explicit-unknown-grouping` | `unknown` | `unknown` (`uncertaintyReasons: ["unknown-head-grouping"]`, no `headDimensions`) |

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/restic-dimensions-corpus.test.ts --maxWorkers=1
```

## Limits

This corpus exercises the offline `reviewResticGroupingDrift` helper only. It
does not invoke restic, modify execution or external evaluation repositories,
or set release thresholds.
