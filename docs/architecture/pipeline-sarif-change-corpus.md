# PipelineGuard SARIF change corpus v1

`pipeline-sarif-change-corpus-v1` is a deterministic, offline synthetic corpus
for measuring whether a PipelineGuard diagnostic is newly introduced on a
changed line when the same rule already fired in the base file.

## Design

- Module: `packages/evidence/src/pipeline-sarif-change-corpus.ts`
- Fixture: `fixtures/evaluation/pipeline-sarif-change-corpus-v1/corpus.json`
- Test suite: `packages/evidence/test/pipeline-sarif-change-corpus.test.ts`

Each case replays both the `base` and `head` revisions through
`runPipelinePackReports` using local in-memory tool ports whose ingestion
stand-in calls `normalizeSarif`. No external tool binary, network service, or
workflow is executed.

Attribution between revisions requires:

- Matching pinned tool versions and configuration references on both revisions.
- Explicit one-to-one line correspondences per repository-relative path:
  - `{ path, baseLine: B, headLine: H }` for surviving lines.
  - `{ path, baseLine: null, headLine: H }` for newly inserted head lines.
  - `{ path, baseLine: B, headLine: null }` for explicitly deleted base lines.
- Exact finding identity `(toolId, ruleId, path, startLine, endLine)` consumed
  one to one as a multiset so repeated rules on adjacent lines and identical
  rule IDs from different tools never mask one another.

Where attribution is unavailable, each available base and head diagnostic remains
`inconclusive`; base diagnostics use `base_only` and head diagnostics retain
their changed-line classification. Failed runs have no available diagnostics.
Reasons are:

- Tool version mismatch (`tool_version_mismatch`)
- Configuration mismatch (`configuration_mismatch`)
- Tool execution or ingestion failure (`base_failed`, `head_failed`, `both_failed`)
- Lines omitted from the explicit correspondence table (`unmapped_line`)

## Cases

1. `inserted-line-same-rule`: new line inserted at line 4 fires the same rule as
   base line 4 (shifted to head line 5).
2. `adjacent-repeated-rules`: two adjacent findings shift down one line while a
   third adjacent occurrence is newly added on head line 13.
3. `shared-rule-id-different-tools`: identical `ruleId` from `actionlint` and
   `zizmor` on the same line do not mask each other.
4. `repaired-finding`: base finding resolved on head is classified `repaired`.
5. `clean-input`: zero findings across all three pinned tools with matching
   versions.
6. `changed-tool-version`: `actionlint` changes from `1.7.7` to `1.7.8`, keeping
   its comparison inconclusive while `zizmor` compares cleanly.
7. `unmatched-line-correspondence`: diagnostics on lines omitted from the
   explicit correspondence table remain `inconclusive` (`unmapped_line`).
8. `failed-tool-comparison`: base `zizmor` execution failure remains
   `inconclusive` (`base_failed`) beside a usable `actionlint` comparison.

## Replay command

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-sarif-change-corpus.test.ts --maxWorkers=1
```

## Fixture scores vs. production floors

Measured fixture results:

- Scorable findings (`new`, `carried`, `repaired`): 8 true positives, 0 false
  positives, 0 false negatives, precision 1.00, recall 1.00 (3 `new`, 4
  `carried`, 1 `repaired`).
- Inconclusive findings: 4 (2 `unmapped_line`, 1 `tool_version_mismatch`,
  1 `base_failed`), tracked separately from scorable findings.
- Tool comparisons: 13 matched one to one (11 `compared`, 1
  `tool_version_mismatch`, 1 `base_failed`).

These numbers are synthetic fixture scores for deterministic regression testing
only. They are **not** production quality floors, do not measure live
PipelineGuard execution or real-world precision/recall, and do not modify CI
gates or the companion evaluation repository. Owner decisions on production
floors and live regression gates remain open.
