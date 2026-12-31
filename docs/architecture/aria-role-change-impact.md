# Static ARIA role change impact

`evaluateAriaRoleChangeImpact` identifies newly introduced ARIA contract
violations caused by an explicit role change on a retained element. It reuses
`evaluateAriaRoleStateContracts` with one versioned caller-supplied mapping on
both the `base` and `head` snapshots. It does not execute a browser, infer
implicit roles, parse source files, or load a built-in role registry.

## Pairing and comparison

Each normalized element carries a repository-relative `document` path, a
`treeScope` token, a stable `elementId`, its explicit `role`, a source
`location`, its `observedAttributes` list, and an `attributesComplete` flag.

Elements are paired strictly by `(document, treeScope, elementId)`. Array order
and source line numbers are never used to pair elements, so moved elements are
tracked accurately and identical element IDs in different documents or tree
scopes remain separate.

Only retained elements whose explicit role changed between `base` and `head`
produce observations. Violations are computed from the actual observed
attributes on both snapshots via `evaluateAriaRoleStateContracts`:

- A `missing_required_attribute` violation on `head` is reported only when the
  same missing requirement was not already present on `base`.
- A `prohibited_attribute` violation on `head` is reported only when the same
  prohibited attribute was not already violated on `base`.
- Corrected role changes and unchanged roles emit no observations.

Observations carry the `head` source location and the WCAG references copied
from the matching attribute rule in the caller mapping. All outputs are capped
at Tier 0 `static_tool`.

## Conservative handling

- **Unknown roles:** Any element whose role is absent from the supplied mapping
  is recorded under `incomplete` with `reason: 'unknown_role'`. Role-change
  observations are suppressed for that pair.
- **Duplicate identities:** If `(document, treeScope, elementId)` appears more
  than once in `base` or `head`, every occurrence is recorded under `incomplete`
  with `reason: 'duplicate_identity'` and excluded from pairing.
- **Incomplete inventories:** Any element with `attributesComplete: false` is
  recorded under `incomplete` with `reason: 'incomplete_attributes'`. When the
  `base` inventory is incomplete, new violation claims for that pair are
  suppressed because prior violations cannot be ruled out. When only `head` is
  incomplete, a newly observed prohibited attribute can still be reported while
  overall `status` remains `'incomplete'`.

## Limits

Complete status means every supplied element was validated and paired against
the caller's mapping. It does not prove WCAG conformance, verify mapping
authority, execute browser or assistive-technology checks, or imply that CI ran.
