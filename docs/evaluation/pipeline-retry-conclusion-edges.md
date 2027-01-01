# Pipeline retry conclusion edges corpus

`fixtures/evaluation/pipeline-retry-conclusion-edges-v1/corpus.json` is a
synthetic, offline replay for `projectPipelineRetryConclusionEdges` and
`comparePipelineRetryConclusionEdges` in `@ctr/evidence`. Both helpers build on
`projectPipelineRunHistory` and `assessPipelineAttemptCoverage` using
`static_tool` evidence from caller-supplied run history records only, with no
GitHub API calls, no workflow execution, and no causal inference.

## Coverage and independent labels

The corpus contains 8 hand-authored cases: 5 determinate cases (3 `defect`, 2
`clean`) and 3 `unknown` cases kept separate from precision and recall
denominators.

- `identical-totals-different-transitions` (`defect`): `.github/workflows/ci.yml`
  keeps identical final workflow totals (`1 success`, `1 failure`) on baseline
  and current while switching all four retry transition witnesses; sibling
  `.github/workflows/lint.yml` remains clean.
- `repeated-identical-outcomes` (`defect`): `.github/workflows/deploy.yml` keeps
  identical final total (`1 failure`) while current repeats `failure` across
  attempts `1 -> 2` and `2 -> 3`, retaining two exact `failure -> failure`
  witnesses.
- `increased-retry-count-same-pair` (`defect`): `.github/workflows/ci.yml` keeps
  identical final total (`2 success`) while `failure -> success` rises from 1 to
  2 across independent runs.
- `clean-matching-retry-paths-with-scope-and-duplicate-noise` (`clean`):
  identical retry transition profiles on baseline and current after ignoring
  unrelated head rows, ignoring unrelated workflow rows, and deduplicating an
  exact repeated row.
- `clean-separate-runs-never-combined` (`clean`): distinct single-attempt runs
  within the same workflow never combine into cross-run transition edges.
- `unknown-missing-and-sparse-high-ordinals` (`unknown`): interior ordinal gap
  (`1` and `3`) and sparse high ordinals near `Number.MAX_SAFE_INTEGER` are
  reported as missing-ordinal adjacency losses without bridging gaps, while
  retaining the observed adjacent completed transition `9007199254740990 ->
9007199254740991`.
- `unknown-pending-latest-attempt` (`unknown`): a pending latest attempt (`3`,
  `in_progress`) is reported as a pending adjacency loss (`2 -> 3`) separately
  from missing-ordinal losses while preserving the completed `1 -> 2` witness.
- `unknown-truncated-history` (`unknown`): `truncated: true` keeps whole-history
  comparability unknown even when observed rows match baseline.

## Local scoring

`packages/evidence/test/pipeline-retry-conclusion-edges.test.ts` matches changed
retry-edge witnesses one to one by exact identity (`caseId`, `workflowId`,
`side`, `change`, `fromConclusion`, `toConclusion`, `runId`, `fromAttempt`,
`toAttempt`) across all 5 determinate cases:

- True positives: `9`
- False positives: `0`
- False negatives: `0`
- Local precision: `1.00` (`9 / 9`)
- Local recall: `1.00` (`9 / 9`)
- Unknown cases kept separate: `3` (`3` unknown workflows, excluded from both
  precision and recall denominators and verified separately for exact unknown
  reasons, separate pending vs missing-ordinal loss counts, and retained
  observed edges)

A perturbation check mutating a single expected witness `toAttempt` produces 8
true positives, 1 false positive, and 1 false negative (precision `8/9`, recall
`8/9`), confirming the scorer catches exact witness mismatches. Reversing
workflow and record order across every corpus case produces identical outputs.

## Replay command

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-retry-conclusion-edges.test.ts --maxWorkers=1
```

## Bounds and limits

- Comparison inputs are bounded to at most `64` expected workflows and `500`
  records per side (`1000` total across baseline and current).
- Adjacent transitions are emitted only for consecutive attempt ordinals
  (`toAttempt - fromAttempt === 1`) within the same `runId` where both attempts
  completed. Missing ordinals are never bridged and separate runs are never
  combined.
- These results describe only this fixed synthetic local corpus. They do not
  establish a per-agent quality floor, live GitHub Actions pagination or
  provider normalization, external `completetech-review-evals` scores, or root
  causes of retries.
- This internal module is not exported from `@ctr/evidence`'s runtime entry
  point (`packages/evidence/src/index.ts`), and external evals and release
  floors remain unchanged.
