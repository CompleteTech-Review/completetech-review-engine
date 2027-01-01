# PipelineGuard page-partition corpus v1

The fictional inventory under
`fixtures/evaluation/pipeline-page-partition-corpus-v1/corpus.json` checks
whether moving a page boundary changes the offline interpretation of an Actions
retry sequence. The test compares `readPipelineRunHistoryPages` against both
independent labels and the single-inventory `projectPipelineRunHistory` call. No
GitHub Actions API calls or production code changes are made.

Cases cover:

- `interleaved-out-of-order-old-head-duplicate`: 8 records across interleaved
  expected workflows (`build.yml`, `deploy.yml`), retries arriving out of order
  (`build.yml` run `501` as attempts `2, 1, 3`), an old-head run (`502`), a
  consecutive exact duplicate (`deploy.yml` run `601` attempt `2`), and an
  unrelated workflow (`docs.yml` run `701`). All 128 contiguous page partitions
  (`2^7`) are tested, including 64 partitions that place a page boundary directly
  between the duplicate records.
- `conflicting-attempt`: 4 records containing a genuinely conflicting duplicate
  (`build.yml` run `510` attempt `1` recorded as both `failure` and `success`).
  All 8 contiguous page partitions (`2^3`) are tested.
- `interrupted-continuation-looks-successful`: 4 records where the first 2
  records look successful (`build.yml` run `520` attempt `1` and `deploy.yml` run
  `620` attempt `1`), while the remaining unread records hold a failed retry and
  an `in_progress` retry. The single-inventory projection resolves to `pending`;
  the interrupted reader is tested under reader error, repeated cursor, and
  missing terminal marker.

A separate label-perturbation check flips the expected `build.yml` final
conclusion to `failure` and confirms the matcher rejects it.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-page-partition-corpus.test.ts --maxWorkers=1
```

## Measured disagreements

- `interleaved-out-of-order-old-head-duplicate`: 0 disagreements across 128
  partitions (64 with a boundary split between the duplicate pair). Every
  partition matched both independent labels and the single-inventory projection
  (`status: completed`, `truncated: false`, `deduplicatedCount: 1`,
  `ignoredOtherHeadCount: 1`, `ignoredUnrelatedWorkflowCount: 1`).
- `conflicting-attempt`: 0 disagreements across 8 partitions. Both
  `projectPipelineRunHistory` and every paged partition threw
  `PipelineRunHistoryError` with reason `conflicting_duplicate`.

## Incomplete cases

- `interrupted-continuation-looks-successful`: kept separate from complete
  partition disagreements because pagination did not finish.
  - Reader error after prefix: `status: incomplete`, `truncated: true`,
    `deduplicatedCount: 0`; both workflows `incomplete` with only attempt `1`
    (`success`) observed.
  - Repeated cursor after prefix: `status: incomplete`, `truncated: true`,
    `deduplicatedCount: 2` (prefix re-read once before stopping on the repeated
    cursor).
  - Missing terminal flag (`nextCursor: null`, `complete: false`):
    `status: incomplete`, `truncated: true`, `deduplicatedCount: 0`; both
    workflows `incomplete` with only attempt `1` (`success`) observed.

## Limits

This is a small deterministic offline corpus for page-boundary invariance and
interrupted-continuation handling. It does not call GitHub Actions, inspect live
retry behavior, evaluate specialist model judgments, or establish a quality
threshold or regression gate. Production code, CI policy, and quality floors are
unchanged; the companion evaluation repository and owner decisions for #429
remain open.
