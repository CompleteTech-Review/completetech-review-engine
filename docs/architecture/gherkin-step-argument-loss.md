# SpecTrace Gherkin step argument loss

`detectGherkinStepArgumentLoss` detects when a retained requirement-linked
Gherkin step loses an attached data table or doc string despite unchanged step
text across two caller-supplied revisions (`previous` and `head`). It stays
internal to `packages/evidence` and works strictly on local normalized inputs.

## Supported subset

- Steps are matched across revisions by caller-supplied stable `id`. Moved line
  numbers and identical step text across separate rules or repeated steps do not
  collide when step identities remain distinct.
- Requirement references are authorized exclusively through
  `correlateRequirementTraceLinks`, using a synthetic per-step line key during
  correlation so distinct steps sharing a file and scenario name remain isolated.
- Only unambiguous steps with complete argument extraction, complete requirement
  inventory, unchanged caller-normalized step text, and an identical resolved
  authorized requirement target set (including target `source`) across both
  revisions are assessed.
- Unrelated authorized targets not referenced by a step do not affect its scope
  or appear in `affectedRequirements`.

## Classified losses

- `argument_removed`: a `data_table` (including header-only) or `doc_string`
  becomes `none`.
- `argument_kind_switched`: a `data_table` becomes a `doc_string`, or a
  `doc_string` becomes a `data_table`.
- `data_table_emptied`: a `data_table` with `dataRowCount > 0` becomes a
  `data_table` with `dataRowCount === 0` (header-only).

Header-only tables that remain header-only emit no loss finding.

## Privacy and output bounds

- Only argument kinds, source coordinates (`line`, optional `endLine`), and
  counts (`rowCount`, `dataRowCount`, optional `columnCount`, optional
  `lineCount`) are projected and returned.
- Table contents, document text, and `stepText` are never emitted in output.
- Extra properties attached to caller argument objects are dropped during
  projection.
- Input sizes are rejected above `GHERKIN_STEP_ARGUMENT_LOSS_LIMITS`: 1,000
  steps, 1,000 authorized targets, and 10,000 total references per revision.
- Output arrays are deterministically sorted and bounded to 1,000 findings and
  1,000 unassessed entries, with `counts` and `truncated` reporting totals and
  whether capping occurred.

## Unassessed cases and limits

- Duplicate step IDs (`ambiguous_step_identity`), duplicate step locations
  `(path, line, scenarioId, ruleId)` with different IDs
  (`ambiguous_step_location`), incomplete revision or step argument extraction
  (`incomplete_extraction`), incomplete requirement inventories
  (`incomplete_inventory`), ambiguous requirement links (`ambiguous_link`),
  changed resolved requirement sets or target sources
  (`unstable_requirement_scope`), and changed step text (`step_text_changed`)
  are reported under `unassessed` and never yield loss findings.
- This helper does not parse `.feature` files, verify live GitHub/Projects
  authorization, wire into the Tier 0 sandbox runner, change package exports, or
  update UI components.

## Evidence ceiling

All results and findings are capped at `model_inferred` and carry
`representsTestExecution: false`. Argument loss findings describe static
specification structure only and never infer runtime pass or failure.
