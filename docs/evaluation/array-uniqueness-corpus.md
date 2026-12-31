# ModelGuard array uniqueness corpus

`array-uniqueness-corpus-v1` is a fictional offline fixture replayed through
`compareModelArrayUniqueness`. Seeded edits cover `maxItems` zero, one, two and
unbounded, with omitted and explicit `uniqueItems: false` prior states. The
corpus also includes an unchanged array limit, uniqueness tightening and
relaxation on different properties, a relaxation-only case, and an unsupported
tuple. Independent labels match each finding by property and prior uniqueness
state, preserving the difference between omission and explicit `false`.

The four complete cases produce 4 true positives, 0 false positives and 0 false
negatives: local precision 1.00 and recall 1.00. The unsupported tuple is
reported as inconclusive and excluded from both denominators. Deliberately
changing one expected property produces 2 true positives, 1 false positive and
1 false negative, confirming that the replay detects both the extra result and
the missed label.

Every result remains `model_inferred`. Replay invokes no model and generates no
output samples. These local measurements cover only this small synthetic
corpus; they set no quality floor and do not change production code, external
evaluations or evaluation policy.
