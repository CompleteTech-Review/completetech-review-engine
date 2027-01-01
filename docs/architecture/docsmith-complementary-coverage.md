# DocSmith complementary coverage replay

This offline Vitest replay exercises `composeDocSmithFileBaseline` across a
fixed four-file Markdown inventory (`docs/alpha.md`, `docs/beta.md`,
`docs/delta.md`, `docs/gamma.md`) while keeping each tool's reviewed count equal
and varying their overlap:

- **Aligned skips**: both tools review `alpha.md` and `beta.md` and skip
  `gamma.md` and `delta.md` (intersection 2, union 2, neither 2).
- **Complementary skips**: `markdownlint` reviews `alpha.md` and `beta.md` while
  `vale` reviews `gamma.md` and `delta.md` (intersection 0, union 4, neither 0).
- **Partial overlap with a neither-tool gap**: `markdownlint` reviews `alpha.md`
  and `beta.md` while `vale` reviews `beta.md` and `gamma.md` (intersection 1,
  union 3, `delta.md` reviewed by neither).
- **Fully measured replay**: both tools review all four files (intersection 4,
  union 4, neither 0).

## What the suite checks

- Per-file tool states match the admitted inventory in canonical order.
- A shared coordinate (`docs/alpha.md:4`) retains independent `markdownlint`
  (`MD022`) and `vale` (`Vale.Spelling`) diagnostics.
- A finding moving to a previously unmeasured file (`docs/delta.md:12`) is
  missed under partial coverage and recovered once both tools review the full
  inventory.
- Empty findings under an incomplete pair never earn clean credit:
  `markdownlint` reports `incomplete` with `coverage: 'unavailable'`,
  `reviewedFileCount: null`, and no `evidenceLevel`; `vale` reports `incomplete`
  with `evidenceLevel: null`. Clean credit is allowed only when both tools
  complete cleanly over the full admitted inventory.
- Exact findings are scored one to one by `(tool, ruleId, path, line)` against
  independently labelled synthetic cases.
- A wrong-location control (shifting `MD022` from line 4 to line 5) produces one
  miss and one extra.
- Local precision and recall are reported separately from evidence completeness,
  so `precision: 1` and `recall: 1` on available findings still keep
  `evidenceComplete: false` and `cleanCreditAllowed: false` when files are
  skipped.

## Replay command

```bash
pnpm --filter @ctr/evidence exec vitest run --pool=forks --maxWorkers=1 test/docsmith-complementary-coverage.test.ts
```

## Evidence limits

This suite stays local to the combined offline evidence projection. It runs no
`markdownlint` or `vale` binaries, reads no repository files, establishes no
execution provenance or authenticated revision binding, and uses synthetic
labels rather than an external evaluation corpus. External evals, per-agent
evaluation floors, and release gates are untouched and remain outside this
work.
