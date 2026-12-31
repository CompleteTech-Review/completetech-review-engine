# Framework rule option drift

`compareFrameworkRuleOptionDrift` compares the effective options of retained
ESLint framework rules across two caller-supplied configuration snapshots. It is
internal to `@ctr/evidence` and is not re-exported from the package entrypoint.

## Selection and trust model

Both snapshots resolve their rule identities and configuration source through
`selectFrameworkLintRules`. On a fork, `selectToolConfigSource` chooses the
platform reference and ignores the repository reference, so repository-only rule
IDs are excluded from comparison. If either side cannot be resolved
(unknown repository identity, missing or ambiguous inventory entry, or
execution mismatch), the comparator returns `unavailable` with the failing side
and reason rather than claiming a clean comparison.

## Input assumptions

- Callers supply already-resolved per-file rule entries (`file`, `plugin`,
  `ruleId`, `severity`, optional `options`) and explicit plugin version pins for
  each configuration snapshot.
- Duplicate `(file, plugin, ruleId)` entries or duplicate plugin pins within the
  same snapshot are rejected as invalid input.
- Only rules present in both selected rule sets and enabled with matching
  severity (`warn`/`1` or `error`/`2`) on both sides are compared for option
  drift. Disabled rules, rules with changed severity, and rules present on only
  one side are counted as skipped.
- Values are restricted to bounded JSON (plain objects, dense arrays, strings,
  finite numbers, booleans, and `null`). Object key order is ignored, positional
  array order is retained (including nested arrays), and missing values are
  distinguished from explicit `null`.

## Separation and output boundaries

- Changed plugin versions, missing plugin pins, and unsupported option values
  (depth/node/size limits, non-finite numbers, sparse arrays, circular
  references, non-plain objects, or non-JSON types such as `undefined` inside
  nested values) are recorded in `excluded` and produce `status: 'incomplete'`
  instead of a clean `compared` result.
- Results report only rule and file attribution (`file`, `plugin`, `ruleId`,
  `severity`, and reason/detail tags) and never copy raw option contents.
- The module never loads a repository configuration, executes ESLint, or infers
  a lint failure.
