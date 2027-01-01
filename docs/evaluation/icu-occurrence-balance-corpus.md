# ICU occurrence balance corpus v1

This synthetic JSON corpus replays decoded source and translation observations
through `compareIcuArgumentMultiplicity`. Its independent literal labels check
drop and repetition diagnostics by argument name, kind, and nested `select`
branch path. The cases cover equal global counts with opposite branch changes,
reordered sibling branches, same-named arguments in separate messages,
unsupported and unavailable parses, and locale-specific plural categories.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-occurrence-balance-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches complete diagnostics to independent labels one to one, so a
missing label, an extra result, or a duplicate result fails. It reports fixture
precision and recall. A deliberately changed label and a duplicate observed
result demonstrate false positive and missed-label accounting. The seeded pair
has the same global argument-kind counts on both sides, while its `short` branch
drops an occurrence and its `long` branch repeats one.

Plural and `selectordinal` branch subtrees are not paired by the current analyzer;
locale-specific plural categories therefore produce no occurrence claim. An
unsupported parse is inconclusive. This is a small synthetic replay of the
existing decoded-tree helper. It does not test parsing, translation services,
ICU/CLDR behavior, external corpora, or live LocaleGuard quality, and its scores
do not set production thresholds.
