# SQLFluff admission parity corpus

`sqlfluff-admission-parity-corpus.test.ts` is an offline synthetic parity suite
that checks whether `mapSqlfluffJsonAdmission` preserves the exact per-file
outcomes and changed-line diagnostics produced by `projectSqlfluffChangeEvidence`
when fed equivalent multi-file inputs at the pinned SQLFluff version (`3.4.2`).

## Scope and design

- Test suite: `packages/evidence/test/sqlfluff-admission-parity-corpus.test.ts`
- Production helpers under test (unchanged):
  - `mapSqlfluffJsonAdmission` (`packages/evidence/src/sqlfluff-json-admission.ts`)
  - `projectSqlfluffChangeEvidence` (`packages/evidence/src/sqlfluff-change-evidence.ts`)
- No external evals, quality floors, release gates, or production source files
  are modified.
- SQLFluff is never executed, and no SQL content is parsed or interpreted.

Each synthetic case carries independently authored expectations for per-path
outcomes (`succeeded` or `failed` with `parsing` / `templating`) and exact
diagnostics `(path, line, position, code, changeMatch, evidenceLevel)`.
Diagnostics are scored one to one as a multiset so extras and misses cannot
cancel out.

## Cases covered

1. **Mixed violations, clean files, similarly named directories, and parsing failure:**
   Combines `migrations/orders.sql` and `reporting/orders.sql` (same basename in
   different directories), a clean file (`migrations/clean.sql`), an unchanged
   file diagnostic (`migrations/unchanged-note.sql`), an exact duplicate
   diagnostic, two distinct rules at the same `(line, position)`, and a
   `PRS`-failed file that also contains an ordinary diagnostic (`LT01`).
   Descriptions and suggested fixes are checked not to leak into output.
2. **Templating failure with ordinary diagnostic and boundary columns:**
   Combines a `TMP`-failed file containing an ordinary diagnostic (`LT05`),
   similarly named files across `migrations/` and `reporting/`, boundary columns
   `1` and `Number.MAX_SAFE_INTEGER`, and a clean file.
3. **Failure-only files:**
   Contains only `PRS` and `TMP` failures and asserts `cleanFiles === 0` so
   failures cannot inflate clean counts.
4. **Incomplete and invalid inputs (rejection boundaries):**
   Verifies both helpers reject missing reviewed files (`incomplete report inventory`)
   and zero boundary columns (`invalid SQLFluff JSON coordinate` /
   `invalid violation`), and that `mapSqlfluffJsonAdmission` rejects conflicting
   `PRS`/`TMP` markers in either order (`ambiguous SQLFluff file failure`),
   without incrementing clean counts.
5. **Wrong-location control:**
   Shifts a single expected diagnostic by column, by line, and to a similarly
   named file in another directory (`migrations/orders.sql` to
   `reporting/orders.sql`) and verifies the one-to-one scorer produces exactly
   one miss (`falseNegatives: 1`) and one extra (`falsePositives: 1`).

## Replay command

```bash
pnpm --filter @ctr/evidence exec vitest run test/sqlfluff-admission-parity-corpus.test.ts --maxWorkers=1
```

## Local scores vs. incomplete evidence and limits

In the deterministic synthetic corpus:

- Local scorable findings: `8` true positives, `0` false positives, `0` false
  negatives (precision `1.00`, recall `1.00`).
- Per-path outcomes: `2` clean files, `4` files with violations, `4` failed
  files.
- Incomplete evidence tracked separately from precision and recall:
  `4` failed files (`parsing` / `templating`), `1` missing-file rejection
  case (checked against both admission and projection), `2` conflicting
  `PRS`/`TMP` marker rejection cases, and `1` zero-column rejection case
  (checked against both admission and projection).

These numbers measure only deterministic offline parity between
`mapSqlfluffJsonAdmission` and `projectSqlfluffChangeEvidence`. They do **not**:

- Run SQLFluff or authenticate tool provenance or sandbox execution.
- Parse raw SQLFluff JSON output or SQL dialects.
- Establish live CI ingestion, DataGuard manifest wiring, or database safety.
- Define production evaluation floors or modify `completetech-review-evals` or
  any release gate.

Owner decisions on quality targets, external corpus additions, and live
regression gates remain open.
