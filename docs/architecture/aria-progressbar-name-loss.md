# Static progressbar accessible name loss

`evaluateAriaProgressbarNameLoss` compares two caller-normalized static snapshots
to flag exposed `progressbar` elements that were previously named (`resolved`) and
now have no accessible name (`missing`).

It is an internal `@ctr/evidence` module for AccessFirst static review. Shared
package exports and live execution paths are unchanged.

## Design and status vocabulary

The helper reuses the `AccessibleNameStatus` vocabulary from
`aria-accessible-name-coverage` (`missing`, `resolved`, `indeterminate`,
`unavailable`, `unsupported`) without reusing its `button-name` rule or
attributing observations to `axe-core`. Findings are reported under the internal
rule `accessfirst/progressbar-name-loss` with Tier 0 `static_tool` evidence.

## Matching and classification

- Elements are keyed by explicit `(documentId, elementId)` so identical IDs in
  different documents stay distinct. Duplicate identities in the same snapshot are
  rejected.
- Snapshot row ordering does not affect matching or output ordering; findings are
  sorted deterministically by document, element, and current source location.
- Native `<progress>` elements (`elementKind: 'native-progress'`) participate only
  when both a resolved `role` and `namingEvidenceSupplied: true` are provided.
- Numeric `value` and `valueText` fields are accepted when present in snapshots
  but are never substituted for an accessible name.
- Indeterminate progress indicators (`indeterminate: true`) remain subject to
  name-loss checks and preserve the flag in findings.
- When `nameTargets` are supplied on a `missing` element, the helper distinguishes
  a confirmed `missing_target` (complete snapshot with missing target references)
  from `unresolved_input` (unresolved target reference or incomplete snapshot),
  falling back to `missing_name` when no target references explain the loss.
- Multiple labels are preserved via `labelCount` and sorted `missingTargetIds`.
- Hidden elements, removed elements in complete snapshots, and elements whose role
  changed away from `progressbar` are counted separately and not flagged.
- Baseline and current repository-relative source locations (including optional
  columns and end positions) are validated, normalized, and preserved.

## Evidence limits

- This helper performs offline comparison of caller-normalized snapshots only.
- It does not parse markup, compute live DOM accessible names, execute a browser
  or checker, or run assistive technology.
- Incomplete evidence (`role: null`, `namingEvidenceSupplied: false`, unknown
  visibility, absent entries in an incomplete current snapshot, or
  `indeterminate`, `unavailable`, or `unsupported` name status) is counted as
  `inconclusive` and never turned into a failure.
- Returned `evidenceClaims` explicitly set `conformance: false`,
  `browserExecuted: false`, and `liveExecution: false`. Callers remain
  responsible for authenticating snapshot provenance and binding both snapshots to
  the reviewed revisions.
