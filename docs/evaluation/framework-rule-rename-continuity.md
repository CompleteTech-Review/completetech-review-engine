# Framework rule rename continuity

`compareFrameworkRuleRenameContinuity` compares normalized ESLint projections using
only the rule correspondences supplied by its caller. Each correspondence binds one
baseline rule ID and one head rule ID to an explicit plugin name and exact plugin
version pair. Duplicate source or destination mappings are marked ambiguous, and a
mapping whose versions disagree with either snapshot's caller supplied plugin pins
is returned as unresolved. Rule IDs that did not change compare by exact identity;
the comparator never guesses aliases from their spelling or loads plugin code.

Diagnostics are grouped by normalized repository path, start and end line, and
mapped rule identity. Counts are compared as multisets, so a rename at a location
can remain unchanged while any excess head occurrences are reported as added.
Output keeps both original rule IDs and plugin versions. Platform or repository
configuration provenance is retained for both snapshots. Missing reports, fatal
parse diagnostics and incomplete coverage of changed files do not produce a
successful comparison. Evidence source and level are inherited from the existing
framework projector and remain capped at `static_tool` for executed static input.

The inputs and outputs are bounded by the existing JSON normalizer limits and a
2,000 row correspondence/coverage limit. This is an offline comparison of caller
provided evidence. It does not authenticate plugin pins, configuration provenance,
scan coverage or report origin; callers remain responsible for those claims. It
does not establish that a rename is semantically equivalent, that ESLint or a
plugin ran, or that all relevant files were inventoried. No runtime wiring or
public export is added.

The targeted Vitest suite uses synthetic reports to cover unchanged IDs, an
explicit rename, multiplicity growth, ambiguous and wrong-version mappings, fatal
parse diagnostics, missing scan coverage, malformed correspondence data and
reordered rule inventories. These cases check deterministic comparator behavior;
they are not a live plugin evaluation or an accuracy estimate.
