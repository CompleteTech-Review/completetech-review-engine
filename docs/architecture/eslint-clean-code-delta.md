# Offline CleanCode ESLint delta

`compareEslintCleanCodeDelta` compares caller-supplied, pinned ESLint JSON reports
for changed paths. It normalizes both reports with the existing ESLint JSON
adapter and independently selects each report's configuration with
`selectToolConfigSource`. The comparison is unavailable unless both selections
resolve to the same source and reference and both trusted provenance records name
the same ESLint version. Fork snapshots can select only a trusted platform
reference; repository references supplied with a fork are ignored by the
selector. An unavailable platform reference stays unavailable.

The caller supplies explicit `{ path, beforeLine, afterLine }` correspondences.
Diagnostics are matched as a multiset by rule ID, path and mapped line, so two
rules at one location remain separate and a shifted line can remain existing.
An after diagnostic at a mapped line without a matching prior rule is newly
observed. Diagnostics outside changed paths are ignored. Fatal parse diagnostics,
missing locations and diagnostics whose lines lack correspondence remain in the
`uncertain` result. If either report fails normalization, the comparison is
unavailable with `report_<normalizer error code>`; no partial report is trusted.

This helper does not execute ESLint, inspect repository rules, choose or modify
FrontendForge configuration, authenticate report bytes, or establish that the
caller-supplied pins and line map are truthful. The trusted caller must bind
reports and mappings to the intended commits and authorize both configuration
references. It makes no CleanCode finding or policy decision and is offline
synthetic-test coverage only.
