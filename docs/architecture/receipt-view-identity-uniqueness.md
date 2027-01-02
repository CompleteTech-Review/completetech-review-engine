# Receipt view identity uniqueness

`renderReceiptProjectViewBindingComment` validates the supplied `ProjectInventory`
with the same identity and list rules used by `planProjectAdditions` before
resolving the approved first view or rendering a completion receipt.

Previously, the renderer checked only that the approved first-view name matched
exactly one entry in `inventory.views` with a non-empty ID. That could accept an
ambiguous inventory where the same view ID appeared under a second view name or
collided with the Project, field, or option IDs.

The renderer now requires:

- `expectedProjectId` and `approvedFirstViewName` to be trimmed, non-empty
  strings of at most 256 characters.
- `inventory.fields` and `inventory.views` (and each field's `options`) to be
  non-sparse arrays of at most 500 entries.
- Field names, option names within each field, and view names to be valid and
  unique.
- Every field ID, option ID, and view ID to be valid and globally unique with
  respect to `inventory.projectId` and every other ID in the inventory.

Any collision or malformed entry prevents receipt rendering even when the
supplied Project and first-view URL observations agree. Reordered unique views
and identical repeated URL confirmations continue to render the same ranges and
counts. Opaque view `settings` are neither inspected nor mutated.

## Limits

- This helper runs purely offline. It does not perform network requests, fetch
  live Project inventories, verify freshness or completeness, authenticate
  caller-supplied evidence, or post comments.
- Owners and callers remain responsible for obtaining complete, trusted live
  read-backs and enforcing any GitHub write or approval policies outside this
  helper.
