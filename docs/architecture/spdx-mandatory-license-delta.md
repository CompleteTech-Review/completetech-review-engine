# Newly mandatory atoms in SPDX expressions

`compareSpdxMandatoryLicenseDelta({ before, after })` is an internal, offline
PolicyAudit helper for #570 (`CTR-E15-F21-T03`). Here “mandatory” means an atom
occurs in every alternative of the supplied expression. For example, changing
`MIT OR ISC` to `(MIT AND ISC) OR (MIT AND Apache-2.0)` makes only `MIT`
mandatory. The comparison describes expression structure. It makes no decision
about legal obligations, compatibility or license approval.

## Comparison

Each side supplies package observations (`name`, `version`, `expression`),
`knownLicenses`, `knownExceptions` and provenance (`origin`, `tool`, `version`).
[SPDX grouping comparison](spdx-expression-grouping.md) normalizes both sides,
matches exact case-sensitive name and version pairs, and collapses observations
with identical canonical trees. Reordering associative operands cannot add an
atom. Identities seen on only one side count toward `unmatchedCount`.

Only changed canonical trees need a traversal. A license contributes its identifier.
A bound pair contributes one string such as `GPL-2.0-only WITH Classpath-exception-2.0`.
Changing the exception or dropping it changes the atom. The identifier grammar
excludes spaces, so a pair cannot collide with a bare identifier. Each `AND` takes
the union of its children's sets and each `OR` takes their intersection. This
visits each node once without generating combinations of alternatives.

`changes` includes a package only when `newlyMandatory` (the set difference
`afterMandatory` minus `beforeMandatory`) is nonempty. Each entry includes all
three deduplicated lists. Packages sort by name then version and atoms sort by
their spelling, all in UTF-16 code unit order. A removal alone produces no entry.

## Limits and evidence

- A missing inventory makes the comparison `inconclusive` with a
  `missing-inventory` diagnostic. When both inventories are present, check the
  per-package `inconclusive` list even if the overall status is `compared`.
  Conflicting observations, unknown licenses or exceptions, and unsupported
  syntax prevent a delta for that package. Diagnostics identify the side and
  reason without copying raw expressions.
- [License normalization](license-expression-normalization.md) limits each side
  to 2,000 observations, one million total observation units and 10,000 entries
  per catalog. Each expression allows 8,192 UTF-16 units, 512 tokens and 32
  levels of parentheses. Invalid outer inputs or exceeded outer limits throw.
  Excess tokens or nesting produce unsupported syntax. Grouping also bounds
  each canonical tree to 1,024 nodes.
- Evidence reaches `static_tool` only if both sides assert `executed`. A missing,
  `caller_claimed` or `model_inferred` side keeps it at `model_inferred`.
  Callers must verify source scope, execution, tool identity, version and catalog
  completeness independently. This helper performs no I/O or tool execution.
  Package exports, sandbox integration, the manifest and UI remain unchanged.
