# Static `aria-activedescendant` relationship checks

`checkAriaActiveDescendant` is an internal offline helper in `@ctr/evidence`
that validates caller-extracted `aria-activedescendant` observations against
explicit, caller-supplied role policies, DOM containment, `aria-owns`
ownership, `aria-controls` popup observations, and versioned Tier 0 rule
mappings. It does not parse HTML or JSX, execute a browser, inspect live DOM
state, alter shared exports, or run external tools.

## Supported input subset

Inputs are bounded synthetic snapshots scoped by explicit `documentId`:

- Provenance and WCAG rule mappings reuse `mapAriaRuleEvidence` (up to 1,000
  rules, exact tool and version match, no duplicate keys).
- Role policies (up to 1,000, distinct by `sourceRole`) declare:
  - allowed `targetRoles`,
  - explicitly permitted relationships from `descendant`, `owned_descendant`,
    and `controlled_popup`,
  - optional `allowedPopupRoles` for controlled popup containers, and
  - the exact `rule` identifier used to look up the caller's WCAG mapping.
    There is no built-in ARIA role or standards table.
- Documents (up to 100, distinct `documentId`) declare `ownershipComplete` and
  optional `controlsComplete`.
- Nodes (up to 1,000, unique `nodeId` per document) carry optional `id`,
  caller-extracted unambiguous `role` (`null` when unresolved), optional
  `parentNodeId`, `connected` status, and optional `ownsIds` / `controlsIds`
  lists (up to 256 IDs each, at most 128 characters, no whitespace or control
  characters).
- Observations (up to 1,000) bind a `documentId`, `sourceNodeId`, `targetId`
  (`literal` or `dynamic`), and a source `location` validated with the existing
  ARIA location conventions (repository-relative path up to 512 characters,
  positive integer coordinates, unrecognized metadata stripped).

## Relationship evaluation and determinism

All ID lookups and graph traversals are strictly scoped to the observation's
`documentId`, so identical IDs in distinct documents never collide or
cross-match. Graph traversal uses a visited set and a fixed cap of 1,000 steps
per check so parent, `aria-owns`, and `aria-controls` cycles terminate without
unbounded traversal.

Diagnostics preserve observation input order, and `duplicateNodeIds` is sorted
lexicographically:

- **Valid / invalid `static_tool` matches** are emitted only when the source
  role has an explicit policy and the policy's exact rule resolves to a WCAG
  mapping via `mapAriaRuleEvidence`:
  - `valid`: target uniquely resolves in the same document, is connected, is
    reachable via an explicitly permitted relationship (`descendant`,
    `owned_descendant`, or `controlled_popup` inside an allowed popup role), and
    has an allowed `targetRole`.
  - `invalid`: `missing_target`, `detached_target`, `disallowed_target_role`, or
    `outside_permitted_subtree` (an existing connected target is not reachable
    via any permitted relationship under complete evidence).
- **Inconclusive diagnostics** omit `rule`, `mapping`, `findingType`, and `wcag`
  so callers do not mistake them for justified rule matches:
  `missing_source_node`, `detached_source`, `unresolved_source_role`,
  `unknown_role_policy`, `missing_wcag_mapping`, `dynamic_target`,
  `duplicate_id`, `unresolved_target_role`, `cycle_detected`,
  `traversal_limit_exceeded`, `incomplete_ownership`, and `incomplete_controls`.

Invalid input rejects the entire call with the fixed error
`invalid normalized input` without echoing input values.

## Evidence limits

Each diagnostic carries only Tier 0 `static_tool` evidence metadata, conditional
on the caller authenticating execution provenance and binding the snapshot, role
policies, and WCAG mappings to that run. Static relationship checks do **not**
infer keyboard focus behavior, screen-reader announcement, visual visibility,
runtime event handling, or WCAG conformance. Integration owners remain
responsible for authentic DOM/source extraction, pinned tools, reviewed role
policies, and authoritative WCAG rule mappings.
