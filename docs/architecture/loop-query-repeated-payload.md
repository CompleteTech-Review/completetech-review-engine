# Loop query repeated payload

`compareLoopQueryRepeatedPayload` compares caller-normalized projected result
byte upper bounds for repeated read sites across two revisions. It quantifies
increases even when row counts per call and selected field counts stay the same
(for example, when a narrow projected field is replaced by a wider one).

Each observation uses the same length-prefixed `(functionIdentity, siteIdentity)`
matching scheme as `loop-query-serialization`, along with `functionName`, `file`,
`line`, `multiplicity`, an explicit finite `rowsPerCall`, and the projected
`fields` list with per-field `maxBytes` and `encoding`. Names and line numbers
do not bind observations; different functions sharing the same site name stay
separate.

The comparator requires:

- complete `before` and `after` snapshots (`complete: true`)
- a common caller-supplied workload (`calls`, non-negative safe integer)
- explicit finite `rowsPerCall` (non-negative safe integer) on each matched
  `repeated` site
- explicit non-negative safe integer `maxBytes` on each projected field
- unique projected `fieldName` values per site (no duplicate projections)
- supported encodings (`fixed`, `utf8`, or `binary`)

Per-row and total upper bounds (`sum(field.maxBytes) * rowsPerCall * calls`) are
computed with checked safe-integer arithmetic. Reordered fields, equal totals,
and zero rows produce no increase diagnostic. `single` and `unknown`
multiplicity sites are ignored. When a matched `repeated` site's estimated total
increases, the diagnostic records `estimatedByteIncrease` and sorted
contributing `fieldChanges` (`added`, `removed`, `widened`, or `narrowed`).

Incomplete snapshots, missing workload counts, unknown `rowsPerCall`, unknown
field widths, duplicate projections, unsupported encodings, and arithmetic
overflow return `status: 'unavailable'` with explicit reason codes rather than
guessing. Duplicate site identities, contradictory function names for one
`functionIdentity`, oversized inventories or field lists, and invalid numeric
or text metadata are rejected.

Every result is `model_inferred`. These numbers are offline upper-bound
estimates derived solely from caller-supplied metadata; they are not database
measurements, do not execute queries or code, and do not claim actual wire size,
compression behavior, or runtime latency.
