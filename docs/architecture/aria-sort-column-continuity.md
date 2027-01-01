# ARIA sort column continuity

`inspectAriaSortColumnContinuity` compares caller-matched table or grid
inventories before and after a change. The caller supplies stable table or grid
pair identities, stable header identities within each snapshot, resolved header
roles, normalized sort directions, logical column identities owned by each
header, ownership completeness, source locations and a versioned WCAG mapping.
This helper does not parse markup, match tables, infer roles, resolve spanning
headers or discover ownership.

Only an active `columnheader` with an explicit `ascending`, `descending` or
`other` sort value is considered. A finding requires the same header identity to
remain active while its complete, unambiguous ownership changes from one logical
column identity to another. If the marker moves to a different header that owns
the original column, the result is matching. A direction-only change is also
matching. `rowheader` entries do not participate in column sort continuity.
Header IDs are scoped to their matched table or grid, so reused IDs in separate
grids are independent.

Multiple active column sort markers, incomplete ownership, or ownership of zero
or multiple columns produce an unknown result and no observation. If an earlier
marker is not retained, the helper reports matching only when an active marker
can be resolved to the original single column; otherwise it is unknown. The
caller is responsible for supplying complete inventories and stable identities.

Inputs are bounded to 200 matched pairs, 1,000 headers across both snapshots,
512-character identifiers and paths, and 1,000,000 aggregate characters.
Malformed or over-limit normalized input is rejected. Results are sorted by pair
identity. Observations preserve the after-side source location and copy WCAG
references from the caller's mapping.

Evidence is capped at Tier 0 `static_tool`. The helper compares supplied
normalized facts only; it does not establish browser or assistive technology
behavior, WCAG conformance, mapping authority, inventory completeness, or that a
tool or CI job ran. The caller must bind the inventories and mapping to the
reviewed source snapshot.
