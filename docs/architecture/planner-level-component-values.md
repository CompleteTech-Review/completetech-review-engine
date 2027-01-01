# Offline Level and Component field proposals

`proposeLevelComponentFieldValues` builds offline `Level` and `Component` item
value proposals alongside `release-field-values` and `specialists-field-values`.
It derives `Level` for every issue returned by `buildPlanHierarchy`, including
the original Program scope issue through epics, features and tasks, and takes
`Component` assignments strictly from explicit approved input.

Item identities (`issueKey` to Project `itemId`), field IDs and option IDs are
resolved against one complete, bounded Project inventory bound to the same
Project ID. The caller supplies exact expected field definitions for `Level` and
`Component` (and optional exact custom `Level` labels; defaults are `Program`,
`Epic`, `Feature` and `Task`). Field names and option labels are matched
case-sensitively within each field's own option namespace, so identical option
labels in different fields never cross-resolve, and existing customer fields,
options, views and unrelated items are preserved untouched.

The helper separates unresolved Project configuration from a usable proposal:

- When both fields exist with matching types and every required option and
  hierarchy item identity is present in the inventory, it returns
  `status: 'ready'` with deterministic proposals sorted by `itemId` (`Level`
  before `Component`) and `unassignedComponentIssueKeys` listing issues with no
  explicit `Component` assignment. Missing components are never guessed or
  inherited from parent or child issues.
- When `Level` or `Component` is missing, has a conflicting type, lacks a
  required option or lacks an item identity for a hierarchy issue, it returns
  `status: 'unresolved'` with structured `ConfigurationIssue` entries and no
  proposals. It never creates a field or option implicitly.
- Structural, scope or ambiguity violations fail closed by throwing: incomplete
  inventories, cross-project inventories or items, duplicate IDs anywhere in the
  inventory, duplicate field names, ambiguous duplicate option labels within the
  same field, duplicate item bindings, invalid hierarchies, unknown or duplicate
  issue keys in component assignments, undeclared expected options and invalid
  field cardinality.

`compareLevelComponentReadback` recomputes the proposals from the approved input
and complete inventory, then compares scoped Project observations by exact
Project ID, item ID and field ID. It separates `verified`, `pending` (no
observation yet) and `mismatch` entries, compares multi-select option sets
independently of order, distinguishes confirmed empty multi-select values from
pending reads, propagates `status: 'unresolved'` without claiming verification,
and rejects cross-project, unknown-item, unassigned-component, duplicate or
stale-field observations.

## Offline boundary

This module is private to `@ctr/planner` (not exported from the package entry
point) and is purely offline. It performs no GitHub GraphQL or REST calls, no
remote reads or writes, no implicit field or option creation, and no
authorization checks. The caller and write-and-verify saga remain responsible
for plan approval, authorization, inventory freshness and completeness, paced
writes, narrow repair, and live verification against GitHub Projects for issues
#674 and #676.
