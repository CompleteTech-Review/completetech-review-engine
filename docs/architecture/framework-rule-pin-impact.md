# Framework rule pin impact

`summarizeFrameworkRulePinImpact` groups active framework lint rules that lose
reproducible comparison when a plugin version pin changes despite identical
effective rule settings. It is internal to `@ctr/evidence` and is not
re-exported from the package entrypoint.

## Selection and reuse

The helper delegates rule selection, snapshot validation, severity normalization
(`off`/`0`, `warn`/`1`, `error`/`2`), and missing-pin/unsupported-value
detection to `compareFrameworkRuleOptionDrift`, which resolves trusted rule sets
through `selectFrameworkLintRules`. On a fork, platform configuration is
selected and repository-only rule IDs are skipped. If either side cannot be
resolved, the helper returns `unavailable` with the failing side and reason.

## Grouping and separation

For every retained enabled `(file, plugin, ruleId)` entry reported by
`compareFrameworkRuleOptionDrift` as `plugin_version_changed`:

- Entries are grouped by exact `plugin` name and exact `beforeVersion` /
  `afterVersion` pins, keeping plugins with matching rule suffixes separate.
- Effective option values are compared with the same bounded canonical JSON
  rules as `framework-rule-option-drift` (plain objects with sorted keys,
  dense arrays preserving order, finite numbers, missing option distinguished
  from explicit `null`, and shared depth/node/size limits).
- Identical effective settings contribute to `affectedFileCount` (each file
  counted once per plugin), `affectedRuleEntryCount`, and a bounded,
  deterministically sorted `witnesses` list with `witnessesTruncated`.
- Changed settings alongside a plugin version change are placed in
  `settingsChanged`.
- Unsupported comparison values on a version-changed plugin are placed in
  `unsupported`.
- Other exclusions from `compareFrameworkRuleOptionDrift` (missing pins and
  unsupported values on unchanged-version plugins) stay in `otherExclusions`.

## Boundaries

The helper never loads ESLint plugins, executes repository configuration,
copies raw option contents into its output, or asserts that a plugin version
change caused a defect or lint failure.
