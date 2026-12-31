# SpecTrace Gherkin step order delta

`compareGherkinStepOrderDelta` compares ordered steps of retained
requirement-linked Gherkin scenarios across two revisions (`previous` and
`head`) using caller-supplied stable scenario and step identities. It stays
internal to `packages/evidence` and works strictly on local normalized inputs.

## Supported subset

- Scenarios are matched across revisions by caller-supplied stable `id`.
  Title edits and line shifts preserve continuity.
- Steps are matched within a retained scenario by caller-supplied stable `id`
  and ordered by ascending source `line` (breaking ties deterministically by
  step `id`).
- Requirement references are authorized exclusively through
  `correlateRequirementTraceLinks`. Only uniquely authorized targets with
  matching `kind`, `identifier`, and `source` across both revisions are
  attached to `affectedRequirements`.
- Optional `keyword` and `resolvedKeyword` metadata are validated when
  provided (primary keywords `given`, `when`, and `then` must agree with
  `resolvedKeyword`), without parsing feature files or judging semantics.

## Inversions and ignored edits

- An inversion is reported when two steps present in both revisions reverse
  their relative order (`prevIndex(earlier) < prevIndex(later)` and
  `headIndex(earlier) > headIndex(later)`), even when the scenario keeps the
  same outcome and step inventory.
- Each inversion preserves `previousLocation`, `headLocation`, `beforeLines`,
  `afterLines`, and sorted `affectedRequirements`.
- Inserted unrelated steps and pure line shifts do not change relative order
  between common steps and produce no inversions.

## Unassessed cases and bounds

- Duplicate scenario IDs, duplicate scenario locations `(path, line, name)` with
  different IDs, duplicate step IDs within a scenario, partial step inventories
  (`stepInventoryComplete: false`), incomplete parses (`parseComplete: false`),
  and ambiguous requirement links are reported under `unassessed` and never yield
  inversions for the affected scenario. When a requirement inventory is incomplete
  (`inventoryComplete: false`), every scenario with a reference in that revision
  is unassessed, including references that resolve to a listed target.
- Input sizes are rejected above `GHERKIN_STEP_ORDER_DELTA_LIMITS`:
  1,000 scenarios, 1,000 authorized targets, 500 steps per scenario,
  10,000 total steps, and 10,000 total references per revision.
- Output arrays are deterministically sorted and bounded to 1,000 inversions
  and 1,000 unassessed entries, with `totalInversions`, `totalUnassessed`, and
  `truncated` reporting whether output capping occurred.

## Evidence ceiling

All findings are capped at `model_inferred` and carry
`representsTestExecution: false`. Step order deltas describe static
specification structure only and never represent executed tests, semantic
equivalence, or passing verification runs.
