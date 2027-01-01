# SpecTrace Gherkin outline row reach

`compareGherkinOutlineRowReach` compares caller-normalized expanded outline rows
and caller-supplied step binding inventories across two revisions. It detects
when a traced row that had an executable `Then` step no longer has any uniquely
bound assertion step.

## Input contract

Each revision contains stable row IDs, source coordinates, effective requirement
references, resolved step keywords, and an explicit binding inventory keyed by
`(rowId, stepId)`. The caller expands Examples substitutions before binding
resolution and supplies a distinct row and binding result for every expanded
instance. This lets two rows using the same step template resolve to different
definitions. The caller also supplies inherited outline and Examples references
as `inheritedReferences`; direct and inherited references are combined by stable
`{kind, identifier}` identity.

Binding statuses are `bound`, `undefined`, or `ambiguous`. A row retains static
assertion reach when any `Then` step has status `bound`, including when other
assertions are undefined or ambiguous. A lost row is classified as
`undefined_then_binding` or `ambiguous_then_binding` only when all its current
`Then` steps have explicit non-bound statuses. Missing per-step records, no
current `Then` step, or an unproven prior bound assertion produce
`missing_binding_information`. Missing stable rows or requirement references
produce `removedTrace`, distinguishing intentional trace removal from a binding
loss. Incomplete row extraction produces `partial_extraction`.

## Bounds and evidence limits

Each revision is limited to 10,000 rows, 10,000 steps, and 10,000 binding
records. IDs and identifiers are limited to 256 characters, names to 256,
paths to 512, and paths must be relative repository paths. Duplicate row IDs,
duplicate step IDs within a row, duplicate binding records, malformed references,
and binding records that point to an unknown row or step are rejected.

Results are static `model_inferred` evidence. The helper never imports or invokes
step definitions and never claims that scenarios executed or passed. The result
can only establish reach from the caller's normalized extraction and binding
inventory; parser accuracy, binding resolver correctness, snapshot identity,
authorization of requirement references, and interpretation of the binding
statuses remain caller responsibilities. Partial extraction and incomplete
binding inventories limit what can be concluded.
