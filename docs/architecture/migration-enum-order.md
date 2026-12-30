# Migration enum order comparison

`compareMigrationEnumOrder` compares caller-supplied, complete before and after
inventories of explicitly ordered database enum types. It complements
`compareMigrationEnumLabels`, which reports removed labels. This module is
internal to `@ctr/evidence` and is not re-exported from the package entry point.

## Input contract

Each side (`before` and `after`) supplies:

- `complete`: must be `true`. Incomplete inventories throw rather than returning
  a clean comparison.
- `enums`: up to 10,000 enum definitions, each with:
  - `schema` and `type`: exact, case-sensitive non-blank strings up to 256
    characters with no control characters. Duplicate `(schema, type)` identities
    within a side are rejected.
  - `ordering`: must be `'ordered'`. If an enum declares `'unknown'` ordering
    semantics, the comparator throws `unknown ordering semantics` instead of
    assuming text order or reporting no change.
  - `labels`: unique, exact, case-sensitive non-blank strings up to 256
    characters with no control characters, in the enum's explicit declared
    order. Repeated labels within an enum are rejected. Total labels per
    inventory are limited to 10,000.

`sources` accepts 1 to 100 unique `{ path, line }` migration source references,
with paths up to 512 characters (`[A-Za-z0-9_./-]+`, no empty, `.` or `..`
segments) and positive safe integer line numbers. Sources are sorted by path
and line and attached to every diagnostic.

## Comparison semantics

- Only enum types present in both inventories with the same exact
  `(schema, type)` identity are compared. Types added or removed entirely are
  ignored.
- Only surviving labels (present in both `before` and `after` for that type) are
  compared. Insertions at the front, middle or end and deletions that preserve
  the relative order of remaining labels produce no diagnostic.
- Ordering is determined strictly by each label's explicit position in `before`
  and `after`. Text sorting does not determine enum order.
- For each enum whose surviving relative order changed, the comparator emits one
  `reordered-enum-labels` diagnostic with a single deterministic `witness` pair:
  `first` appeared before `second` in `before`, and after `second` in `after`.
  It scans each surviving enum once in `after` order and stops at the first
  label whose `before` index is smaller than the largest `before` index seen so
  far, so it never enumerates all inversions.
- Diagnostics are sorted by `(schema, type)` and include provenance
  `{ validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' }`.
- Inputs are never mutated and no I/O, SQL execution or data inspection occurs.

## Limits

- The comparator evaluates declared, normalized label lists only. It makes no
  claim about stored rows, live database behavior, SQL execution or query plans.
- The caller must establish inventory completeness, normalization, explicit
  ordering semantics, source relevance and binding to the authorized review.
- Type renames, column mapping, label removal reporting (covered by
  `compareMigrationEnumLabels`) and SQL parsing are outside this helper.
- Provenance sets a maximum evidence level of `static_tool`; it does not prove a
  tool ran or authorize an evidence assignment.
