# Tuple distinctness corpus v1

This local synthetic corpus evaluates `compareModelOutputTupleUniqueConflicts` in
`packages/evidence/src/model-output-tuple-unique-conflicts.ts` against independently
written expected results for small finite tuple domains. Supported cases cover:

- Mandatory positions competing for unique values even when the tuple union has
  enough total values (`mandatory-subset-conflict`, `nonadjacent-subset-conflict`,
  `typed-integer-number-conflict`).
- Successful augmenting reassignment (`reassignment-succeeds`).
- Optional suffix positions beyond `minItems` (`optional-suffix-ignored`).
- Distinct primitive JSON types (`typed-primitives-distinct`).
- A removed `uniqueItems` constraint (`removed-uniqueness-constraint`).

Unsupported inputs (`unsupported-items-keyword` and `duplicate-enum-entry`) are
kept separate from feasible tuples; they must return `status: 'inconclusive'` with
`diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }]` and are
excluded from positive witness scoring.

The test follows the same local pattern as the
[AccessFirst mapping baseline corpus](access-first-baseline-corpus.md). It compares
exact validator outputs, independently enumerates mandatory assignments for the
tiny supported tuples to cross-check the hand labels (and checks that each positive
witness has fewer compatible values than positions), scores positive labels by
`(caseId, property, positions)` counting duplicate actual witnesses only once per
match, and checks a negative control that alters one witness (`[0, 2]` to `[0, 1]`)
to confirm both a miss and an extra (precision and recall `2/3`).

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/tuple-distinctness-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

On the seven supported cases (three positive witnesses, four feasible negatives)
and two separated inconclusive cases, the focused run produced 3 true positives,
0 false positives, 0 misses, precision `1.00`, and recall `1.00`.

These results measure only exact offline output on this small synthetic corpus.
All outputs carry `evidenceLevel: 'model_inferred'`. The corpus does not test
live model providers, external evaluation corpora, owner-set quality floors, or
regression gates. Production code, external corpora, and owner-set floors remain
unchanged.
