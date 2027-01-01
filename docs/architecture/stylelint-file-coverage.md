# Offline Stylelint file coverage

`evaluateStylelintFileCoverage` compares a caller-supplied list of changed
stylesheets requiring lint with normalized per-file completion observations. The
caller supplies a run identity, Stylelint version and Tier 0 pin, plus a boolean
saying whether its requested-file inventory is complete. Each observation carries
the same run identity and pin, a repository-relative stylesheet path, and one of
`completed`, `parse_failure` or `skipped`. Completed observations include an
optional non-negative warning count; zero means `clean`, and a positive count
means `warnings`.

A complete inventory with matching pins distinguishes clean completion, warnings,
parse failure, explicit skip and a missing result. Missing is reported only when
the inventory is complete and all observed pins match. An incomplete requested-file
inventory or any mismatched observation pin makes the inventory `unknown` and all
requested files unknown. Paths are matched exactly, so equal basenames in different
directories remain independent. Duplicate inventory paths and duplicate observation
rows are rejected. Inputs are limited to 1,000 files and observations and 512 path
characters; identities are bounded and validated. Output paths are sorted for
stable results.

This internal pure helper does not run Stylelint, authenticate the caller's run,
validate the normalizer, or inspect CSS. It emits only file paths and coarse states,
not messages or CSS. It provides no evidence that a stylesheet rendered, that a
browser or visual check ran, or that lint was configured correctly. Integration
owners must bind the caller's list and observations to the actual pinned run and
establish the inventory's completeness. No live integration or execution is claimed.
