# SPDX expression logical grouping comparison

`compareSpdxExpressionGroupings` is an internal offline helper in `@ctr/evidence`
that compares bounded normalized SPDX license expressions for the same component
identity (`name` and `version`) across a `before` and `after` inventory. It identifies
changes to logical grouping that token inventories alone cannot show, such as moving
parentheses across `AND` and `OR` operators or moving a `WITH` exception between
licenses.

This helper is not exported from the package entry point and does not change sandbox
execution, policy enforcement, publication, or license compatibility decisions.

## Supported inputs and normalization rules

Both inventories are validated and parsed with the existing
`normalizeLicenseObservations` helper in
[`license-expression-normalization.ts`](../../packages/evidence/src/license-expression-normalization.ts).
The same identifier grammar, uppercase operator rules (`AND`, `OR`, `WITH`),
caller-supplied `knownLicenses` / `knownExceptions` catalogs, provenance fields, and
outer bounds apply.

Canonicalization converts each parsed binary `LicenseTree` into a flattened,
canonical structure:

- **`WITH` attachments are preserved.** An exception stays attached to its specific
  unparenthesized license identifier and is never moved across `AND` or `OR`.
- **`AND` and `OR` remain distinct.** `AND` binds more tightly than `OR`; no
  distributive, absorption, or legal equivalence rewrites are performed.
- **Associative ordering and redundant parentheses are ignored.** Nested `AND`
  operands flatten into a single sorted `and` node, nested `OR` operands flatten into
  a single sorted `or` node, and redundant parentheses are removed. Operands are
  sorted deterministically by UTF-16 code unit order of their canonical string.
- **Duplicate operands within an associative group are preserved.** Idempotence
  rewrites are not applied.
- **Canonical rendering is deterministic.** `or` operands inside an `and` group are
  parenthesized; `and` operands inside an `or` group are not.

For each exact, case-sensitive `(name, version)` present in both inventories whose
canonical structures differ, the result includes both the `before` and `after`
raw expression, canonical string, and canonical tree. Results are sorted
deterministically by `(name, version)`.

## Inconclusive results and limits

- **Missing inventories.** If either `before` or `after` is omitted or `null`, the
  function returns `status: 'inconclusive'`, `evidenceLevel: 'model_inferred'`, and
  `missing-inventory` diagnostics without throwing.
- **Unsupported syntax and excessive nesting.** Expressions rejected by
  `normalizeLicenseObservations` (including more than 32 nested parentheses, more
  than 512 tokens, `LicenseRef-`, `DocumentRef-`, `+`, `NONE`, `NOASSERTION`, or
  lowercase operators) produce an `inconclusive` component entry with
  `unsupported-expression`.
- **Unknown identifiers.** Expressions containing license or exception identifiers
  absent from the caller's inventory produce an `inconclusive` component entry with
  `unknown-identifier` and the reported unknown identifiers.
- **Ambiguous observations.** Multiple observations for the same `(name, version)`
  within one side that normalize to the same canonical structure collapse; differing
  canonical structures or mixed valid/invalid observations produce an `inconclusive`
  component entry with `ambiguous-observation`.
- **Unmatched components.** Components present on only one side are counted in
  `summary.unmatchedCount` and do not produce grouping changes.
- **Bounds.** Canonicalization is iterative to avoid call-stack overflow on long
  flat chains and enforces a ceiling of 1,024 canonical nodes per expression. Outer
  input validation limits remain those of `normalizeLicenseObservations` (2,000
  observations, 8,192 UTF-16 units per expression, 1,024 per name or version, one
  million total units, 10,000 inventory entries per catalog).
- **Evidence level.** The overall `evidenceLevel` is the weaker of the two sides
  (`model_inferred` if either side is `model_inferred` or missing; `static_tool`
  only when both sides assert `executed`).

## What this does not do

This helper performs no I/O, fetches no license data, executes no scanner or sandbox
tool, evaluates no legal or policy compatibility, and does not prove that caller-supplied
provenance or license catalogs are authoritative. See
[Offline license expression normalization](license-expression-normalization.md) and
[ScanCode license inventory changes](scancode-license-changes.md) for the surrounding
offline normalization conventions.
