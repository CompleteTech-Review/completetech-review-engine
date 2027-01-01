# Gherkin outline filtered requirement coverage

`compareGherkinOutlineFilterCoverage` compares caller-parsed before and after snapshots for explicitly selected Scenario Outline example rows. The caller supplies normalized effective tags, stable expanded row IDs, explicit requirement references, authorized target inventory, and snapshot completeness. This is offline evidence capped at `model_inferred`; it does not parse Gherkin, infer execution, or call external systems.

## Selection and comparison

- Tags are trimmed, lowercased, and normalized without an optional leading `@`; duplicate effective tags are removed.
- Include and exclude entries are exact tags unless the final character is `*`, in which case they match a literal prefix. An empty include set selects all rows. Any matching exclusion wins.
- Requirement coverage is counted only across rows selected by the same caller-supplied matcher in each snapshot. References are explicit and exact; no link is inferred from tag names.
- A retained authorized requirement is reported when its last selected row is lost but one or more linked rows still exist. If no linked row remains and previously selected rows were deleted, the outcome is `rows_deleted`. Requirements absent from the authorized inventory are marked `unknown_requirement`.
- Changed effective tags are reported for corresponding stable row IDs. Row locations include the feature path, outline line, row line, and stable ID, so equal scenario labels in separate features remain distinguishable.
- Rows with unknown effective tags are listed separately. If such a surviving row links a requirement, it prevents a definitive loss report for that requirement.
- Incomplete snapshots or authorized requirement inventory produce `inconclusive` status and no loss claims.

## Bounds and assumptions

Each snapshot and the authorized inventory are capped at 10,000 entries; aggregate references per snapshot and each matcher set are capped at 10,000. Identifiers, paths, lines, tag syntax, duplicate row IDs, and duplicate row references are validated. Stable IDs and normalized references are caller assertions bound to their corresponding revisions. Authorization, parsing completeness, and tag inheritance correctness remain caller responsibilities. No arbitrary tag expression language is evaluated.
