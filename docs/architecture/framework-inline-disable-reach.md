# Framework inline disable reach

`compareFrameworkInlineDisableReach` is an internal, offline Tier 0 helper in
`packages/evidence/src/framework-inline-disable-reach.ts` that explains newly
suppressed framework lint diagnostics caused by an existing matched inline
disable directive spanning more code between a baseline and a head snapshot. It
is not exported from the shared `@ctr/evidence` package entry point.

## Inputs and assumptions

- Active diagnostics and parse errors come from
  [`projectFrameworkLintEvidence`](framework-lint-evidence.md) for both the
  baseline and head ESLint JSON reports.
- Suppression observations, inline disable directive records, and statement
  correspondence records are supplied explicitly by the caller. Each array is
  bounded by `INLINE_DISABLE_REACH_MAX_ENTRIES` (`TOOL_JSON_MAX_RESULTS`, 2000)
  and validated completely (sparse array checks, safe integer line numbers,
  repository-relative paths, identifier syntax, and directive geometry) before
  filtering to the active `toolVersion` and selected `ruleIds`.
- Directives use explicit `directiveId` identities, normalized `ruleScope`
  (`{ kind: 'all' }` or deduplicated, sorted `{ kind: 'rules', ruleIds }`),
  `kind` (`block_disable`, `disable_next_line`, or `disable_line`), disable
  location, optional `enableLine` boundary (for `block_disable` only), and
  inclusive covered line interval (`coveredStartLine`, `coveredEndLine`).
- Statements use explicit `statementId` identities and inclusive line spans to
  establish correspondence across snapshots so pure line shifts are not mistaken
  for expanded reach.
- Extra properties (such as comment text, justification text, or raw source
  lines) are never copied into normalized or returned values.
- The caller is responsible for authorizing the repository and head SHA, binding
  reports and inventories to those revisions, and attesting `origin` and
  `provenance`.

## Outcomes

The return value is a discriminated union following
[`framework-lint-suppression-delta.ts`](framework-lint-suppression-delta.md):

- `missing_evidence`: any baseline or head report, suppression inventory,
  directive list, or statement list is omitted.
- `tool_version_mismatch`: baseline and head provenance report different ESLint
  versions.
- `rule_selection_changed`: baseline and head selected rule ID sets differ
  (compared order-independently).
- `parse_errors`: either snapshot contains fatal ESLint parse errors, kept
  separate so unparseable files are never classified as explained or suppressed.
- `compared`: returns deterministically sorted, frozen arrays:
  - `explainedByExpandedDirective`: a retained statement moved from outside a
    matched unchanged directive's covered interval into it, with a single active
    baseline diagnostic replaced by a single head suppression observation for a
    covered rule. Preserves file, rule, diagnostic, suppression, statement, and
    directive locations and classifies `expansionReason` as
    `earlier_disable_placement`, `moved_enable_boundary`, or
    `both_boundaries_expanded`.
  - `unexplained`: a newly suppressed diagnostic on a retained statement with no
    matching expanded directive (`no_matching_expanded_directive`).
  - `ambiguous`: locations or identities that cannot be attributed without
    guessing (`missing_location`, `multiple_active_diagnostics`,
    `duplicate_suppression_rows`, `duplicate_directive_id`,
    `duplicate_statement_id`, `directive_kind_changed`,
    `directive_scope_changed`, `overlapping_directive_scopes`).

When either snapshot has `caller_claimed` or `model_inferred` origin, the
combined `evidenceLevel` stays `model_inferred` and `source` stays `model`.

## Unsupported cases and limits

- Does not execute ESLint or customer ESLint configuration.
- Does not parse source files or inline directive comments directly; callers
  must supply structured directive identities and statement correspondence.
- Does not infer causes when directive identities, statement correspondence, or
  suppression observations are missing, ambiguous, or overlap for the same rule.
- Does not model `eslint-disable` comments whose rule scope or kind changed
  between snapshots as expanded reach (those are reported as `ambiguous`).
- Does not handle heuristic alignment for unmatched statements or files with
  parse errors.
- Does not verify completeness or authenticity of caller-supplied inventories.
- Internal to `@ctr/evidence`; not wired into runtime workflows or UI surfaces.
