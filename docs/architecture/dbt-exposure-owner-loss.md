# dbt exposure owner loss

`compareDbtExposureOwnerLoss` compares two caller-normalized snapshots. Each
snapshot asserts `inventoryComplete` for both the exposure and model lists.
The helper joins retained exposures by exact `exposure.<package>.<name>` IDs.
A loss requires `owner_present` to change from `true` to `false` and at least
one upstream model with `classified: true` in the **after** snapshot. A
replacement owner keeps the flag true. Added, deleted and previously unowned
exposures produce no loss.

## Witnesses

Only declared `depends_on.nodes` edges count. Each target is a
`model.<package>.<name>` ID with an optional numeric version suffix such as
`.v2`. A sorted breadth-first walk visits each upstream model once per
exposure and snapshot, including in cycles. Each loss gives the previous and
current exposure locations and one shortest current path per classified
ancestor. Paths start at the exposure's direct model and include each
model's ID and source location through the classified model. Equal lengths
are ordered by the full sequence of IDs, so a diamond yields the
lexicographically first shortest route. Exposures are processed in ID order,
with diagnostics in snapshot and traversal order.

## Uncertainty and limits

- A false completeness assertion on either side suppresses all losses.
  Omitted or null owner flags on retained exposures produce side-specific
  diagnostics. Only an explicit false flag establishes absence.
- For a potential removal, both reachable graphs must resolve. Missing
  dependency lists, unknown model references and omitted or null
  classification flags suppress the affected exposure and produce
  diagnostics. An empty dependency list is complete. A known unclassified
  model can still lead to a classified ancestor.
- Each snapshot allows 5,000 exposures, 5,000 models and 20,000 total edges.
  IDs and repository-relative paths are limited to 512 characters. Lines
  must be positive safe integers. Malformed records, duplicate IDs or
  edges and oversized inputs raise a generic error. The comparison shares a
  budget of 100,000 node visits, edge inspections and witness steps. Exhaustion
  produces a traversal diagnostic and discards all losses.

This internal, offline comparison returns only `model_inferred` evidence.
Callers supply accurate completeness, classification, presence and source
locations, keeping IDs and paths free of contact details. Owner identities
are unnecessary. The helper projects only IDs and path/line locations into
witnesses. It never derives classifications from names, parses SQL, runs dbt
or queries a warehouse. The result establishes neither actual data access
nor responsibility for the exposure and makes no blocking decision.
