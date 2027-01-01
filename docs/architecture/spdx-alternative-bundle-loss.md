# SPDX alternative bundle loss comparison

`compareSpdxAlternativeBundleLoss({ before, after, candidates })` is an internal,
offline PolicyAudit helper for #570 (`CTR-E15-F21-T03`). It checks caller-supplied
complete candidate assignments of SPDX license choices against normalized SPDX
expressions for all participating components on both revisions. It reports newly
lost candidate IDs and the components responsible, even when each component still
individually admits some valid license choice.

This helper is not exported from `@ctr/evidence`. It performs no I/O, executes no
scanner or sandbox tool, does not enumerate possible license combinations, and does
not choose acceptable licenses or make legal determinations.

## Input model and semantics

Each revision (`before`, `after`) uses the same `SpdxExpressionInventory` contract
as [SPDX grouping comparison](spdx-expression-grouping.md): component observations
(`name`, `version`, `expression`), `knownLicenses`, `knownExceptions`, and
`provenance`. Both sides are validated and parsed with
`normalizeLicenseObservations` in
[`license-expression-normalization.ts`](../../packages/evidence/src/license-expression-normalization.ts).

Each candidate assignment provides a unique `id` and a `choices` array covering all
participating `(name, version)` components. Each choice supplies a non-empty list
of selected SPDX atoms (`license`, plus optional `exception`). Evaluating a
component's normalized expression tree against its selected atom set preserves the
existing normalization semantics:

- **`AND`** requires every operand to be satisfied by the selected atom set.
- **`OR`** requires at least one operand to be satisfied by the selected atom set.
- **`WITH`** requires the exact `{ license, exception }` pair; a bare license or a
  different exception does not match.
- **Equivalent regroupings** (for example, commutativity, associativity, or
  distributivity across `AND` and `OR`) preserve the same satisfaction outcome for
  every candidate assignment.

A candidate is reported in `lostCandidates` only when it satisfies every
participating component on `before` and fails at least one component on `after`.
`failingComponents` lists the exact components that fail on `after`. Candidates not
satisfied on `before` are counted in `summary.unaffectedCount`. All output lists
and diagnostics are sorted deterministically by UTF-16 code unit order.

## Inconclusive results, bounds, and evidence

- **Missing inventories.** If either `before` or `after` is missing or `null`, the
  result returns `status: 'inconclusive'`, `evidenceLevel: 'model_inferred'`, and a
  `missing-inventory` top-level diagnostic without throwing.
- **Per-candidate diagnostics.** Any candidate with duplicate component choices,
  missing components on either side, omitted participating components
  (`incomplete-assignment`), components whose expressions are ambiguous,
  unsupported, or contain unknown identifiers (`component-inconclusive`), or
  selected atoms absent from either side's `knownLicenses` / `knownExceptions`
  catalog (`unknown-identifier`) is placed in `inconclusiveCandidates` and never
  reported as lost.
- **No raw expression leakage.** Diagnostics report component identities, sides,
  reasons, and identifier codes without copying raw expression text.
- **Bounds.** Outer validation enforces at most 500 candidates, 500 choices per
  candidate, 10,000 total choices, 64 atoms per choice, 256 UTF-16 units per
  candidate ID, 1,024 per component name or version, and 1,000,000 total text units.
  Invalid shapes, malformed SPDX identifiers, duplicate candidate IDs, and exceeded
  outer limits throw. Expression normalization inherits the bounds of
  `normalizeLicenseObservations`, and tree fingerprinting enforces a ceiling of
  1,024 canonical nodes.
- **Evidence level.** Overall `evidenceLevel` is `static_tool` only when both
  revisions are present and assert `provenance.origin === 'executed'`; otherwise it
  is `model_inferred`.

## What this does not do

This helper does not decide which license bundles are acceptable, enumerate all
combinations across components, modify package exports, change sandbox execution,
or imply that any external tool or CI check executed. Callers remain responsible
for verifying provenance, catalog completeness, and legal policy decisions.
