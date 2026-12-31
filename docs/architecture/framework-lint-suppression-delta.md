# Framework lint suppression delta

`compareFrameworkLintSuppressions` is an internal, offline Tier 0 helper in
`packages/evidence/src/framework-lint-suppression-delta.ts` that distinguishes
resolved framework diagnostics from diagnostics that were explicitly suppressed
between a baseline and a head snapshot. It is not exported from the shared
`@ctr/evidence` package entry point.

## Inputs and assumptions

- Active diagnostics and parse errors come from
  [`projectFrameworkLintEvidence`](framework-lint-evidence.md) for both the
  baseline and head ESLint JSON reports.
- Suppressed locations are supplied separately by the caller as a bounded
  inventory (`SUPPRESSION_INVENTORY_MAX_ENTRIES = 2000`) keyed by
  repository-relative `path`, `toolVersion`, exact `ruleId`, inclusive line span
  (`startLine`, `endLine`), and `kind`.
- The entire suppression inventory is validated (bounds, safe integer lines,
  path rules, identifier syntax) before filtering to the active `toolVersion`
  and selected `ruleIds`.
- Suppression justification text is intentionally excluded from both the input
  contract and all output objects. Extra runtime properties (such as a
  `justification` field) are never copied into returned values.
- The caller is responsible for authorizing the repository and head SHA, binding
  both reports and suppression inventories to those revisions, and attesting
  `origin` and `provenance`.

## Outcomes

The return value is a discriminated union that keeps non-comparable states
separate from resolved or suppressed results:

- `missing_evidence`: baseline or head report or suppression inventory is
  omitted. Missing inventories are never treated as clean or resolved.
- `tool_version_mismatch`: baseline and head provenance report different ESLint
  versions.
- `rule_selection_changed`: baseline and head selected rule ID sets differ
  (compared order-independently).
- `parse_errors`: either snapshot contains fatal ESLint parse errors, exposed
  separately so disappeared diagnostics are not misclassified as resolved.
- `compared`: classifies in-scope locations into immutable lists:
  - `newlySuppressed`: a single previously active diagnostic disappeared and
    matches a single head suppression row (with no baseline suppression row) at
    the same `(path, toolVersion, ruleId, startLine, endLine)`.
  - `resolvedWithoutSuppression`: a single previously active diagnostic
    disappeared with no matching suppression row in baseline or head.
  - `unchangedSuppressions`: a location with a single suppression row in both
    baseline and head and no active transition to newly suppressed.
  - `ambiguous`: locations with missing line numbers, multiple active
    diagnostics at the same location, or duplicate suppression rows.

When either snapshot has `caller_claimed` or `model_inferred` origin, the
combined `evidenceLevel` stays `model_inferred` and `source` stays `model`.

## Limits

- This module does not execute ESLint or project configuration, parse inline
  disable comments from source files, read CI artifacts, or modify manifests.
- Matching uses exact `(path, toolVersion, ruleId, startLine, endLine)` tuples;
  line shifts caused by unrelated edits are not heuristically aligned.
- It does not verify that a caller-supplied suppression inventory is complete
  or authentic.
- It is internal to `@ctr/evidence` and is not yet wired into runtime workflows
  or UI surfaces.
