# SpecTrace Gherkin trace-merge evaluation note

`analyzeGherkinTraceMerge` compares caller-normalized `Then` step outcome sets
per uniquely authorized requirement across explicit predecessor-to-successor
Gherkin scenario merges. Requirement references in both `previous` and `head`
revisions are correlated exclusively through `correlateRequirementTraceLinks`.
When several scenarios merge into one successor (`predecessorIds.length >= 2`),
any predecessor outcome for a linked requirement that does not appear in the
merged successor or in another explicitly mapped successor linked to the same
requirement is reported—even when the merged scenario still carries every
requirement tag. Each finding preserves the source path, scenario line, and
assertion line of the former assertion alongside the retained successor scenario
coordinates.

## Local corpus replay

The nine fictional cases in
`fixtures/evaluation/gherkin-trace-merge-v1/corpus.json` carry independently
authored literal defect, clean, and unknown/unassessed labels. They cover:

- a merge that keeps every requirement tag while dropping one requirement's
  separate `Then` outcome;
- two separate feature files sharing the exact same feature title, scenario
  names, and line numbers;
- a three-way merge that drops both a requirement tag and its separate outcome;
- an outcome retained through another explicitly mapped scenario for the same
  requirement (clean);
- harmless deduplication of a shared `Then` assertion across merged scenarios
  (clean);
- an ambiguous authorized requirement link behind competing targets (unknown);
- a partial step inventory on a merged successor (unknown);
- a partial step inventory on a predecessor scenario (unknown);
- an incomplete authorized target inventory with an unmatched reference
  (unknown).

From the repository root, with Node 24 and workspace dependencies installed,
run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/gherkin-trace-merge.test.ts --maxWorkers=1 --reporter=verbose
```

The Vitest suite matches complete findings and unassessed records one to one by
exact canonical witness (including requirement identifier, missing outcome ID,
former assertion coordinates and lines, retained scenario coordinates and line,
tag-retention flag, unassessed stage/reason, and `model_inferred` evidence
level). Clean cases and unknown cases are never folded into defect counts; any
finding emitted on a clean or unknown case counts as a false positive.

Measured local fixture scores:

| Group                      |  TP |  FP |  FN | Precision | Recall |
| -------------------------- | --: | --: | --: | --------: | -----: |
| Defect witnesses           |   3 |   0 |   0 |       1.0 |    1.0 |
| Unknown/unassessed records |   6 |   0 |   0 |       1.0 |    1.0 |

Clean cases observed: `2/2` clean cases with `0` false positives (`0` defect
findings across all `4` unknown cases).

## Input and output bounds

- `maxScenariosPerRevision`: `1,000`
- `maxMappings`: `1,000`
- `maxPredecessorsPerMapping`: `100`
- `maxTotalMappingEdges`: `10,000`
- `maxLinkedTargets`: `1,000`
- `maxOutcomesPerScenario`: `500`
- `maxTotalOutcomesPerRevision`: `10,000`
- `maxTotalReferencesPerRevision`: `10,000`
- `maxLine`: `1,000,000`
- `maxIdLength` / `maxNameLength` / `maxFeatureTitleLength`: `256`
- `maxPathLength`: `512`
- `maxOutputFindings` / `maxOutputUnassessed`: `1,000` (sorted deterministically
  before truncation, with `totalFindings`, `totalUnassessed`, and `truncated`
  reported)

Invalid paths, control characters, duplicate scenario IDs or `(path, line, name)`
locations within a revision, unknown mapping IDs, duplicate successor mappings,
empty predecessor lists, and oversized inputs throw
`Invalid gherkin trace merge input` without echoing raw input values or mutating
caller data.

## Limits

- This is an internal offline static helper in `@ctr/evidence` and is not added
  to public runtime exports (`packages/evidence/src/index.ts`).
- All outputs are capped at `model_inferred` with
  `representsTestExecution: false`. Passing or failing findings never imply that
  Gherkin feature files were parsed, executed, or verified in CI.
- Callers remain responsible for authenticating and authorizing `linkedTargets`,
  extracting and normalizing `Then` step identities, supplying accurate
  predecessor mappings, and marking partial step, mapping, or target inventories
  as incomplete.
- Uncertain results (`partial_step_inventory`, `ambiguous_link`,
  `incomplete_inventory`, `incomplete_mapping`) stay in `unassessed` rather than
  producing defect findings or claims of clean coverage.
- These synthetic scores measure only `analyzeGherkinTraceMerge` on the local
  fixture. They do not touch `completetech-review-evals`, set or modify any
  per-agent evaluation floor, or add a release or CI regression gate; those
  require owner decisions and external repository/harness integration (#475,
  #478).
