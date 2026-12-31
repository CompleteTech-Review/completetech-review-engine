# Protobuf enum alias and number corpus

`enum-alias-number-corpus-v1` is a fictional, versioned local replay set for
`diffProtobufEnums`. Its seven cases cover a two-symbol swap that preserves the
numeric set, an alias rename while a peer alias remains, nested enums with the
same short name, a negative renumbering, declaration reorder, alias addition,
restored values, and an incomplete inventory with a visible renumbering.

The Vitest labels are authored independently in the fixture. They identify each
observation by kind, fully qualified enum, symbol, and the applicable old and
new numbers. Reused-number observations include both the old and new symbols
and the reused number. Added values have their own label shape. The test
requires exact case coverage and one-to-one multiset matching, then deliberately
changes a symbol in both a changed-number label and a reused-number label to
prove the matcher rejects each mistake.

Local replay:

```bash
pnpm --filter @ctr/evidence exec vitest run test/enum-alias-number-corpus.test.ts --maxWorkers=1
```

Measured scope: on the six complete cases, precision is 1.0 (9 true positive
observations, 0 false positives) and recall is 1.0 (9 true positive
observations, 0 false negatives). This includes all changed-number, removed,
addition and reused-number diagnostics. The incomplete case is reported separately:
its visible renumbering is included in exact case coverage, while its possible
removal is unavailable because the after inventory cannot establish absence.
These are synthetic fixture measurements, not repository-wide recall or a
production quality floor. The corpus does not evaluate external extraction,
`buf` execution, CI ingestion, or floor selection.
