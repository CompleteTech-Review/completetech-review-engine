# Interpolation formatter corpus

`interpolation-formatter-corpus-v1` is a versioned set of synthetic decoded
translation trees for `compareI18nextFormatterParity`. It covers repeated
variable occurrences with different formatters, a missing date formatter, a
formatter added to plain interpolation, formatters exchanged across variables,
placeholder reordering and punctuation in a single path segment. It also keeps
incomplete source and target trees separate from unsupported formatter syntax.

The replay checks exact diagnostic objects, including variable, escaping mode,
formatter, and path attribution independently of message order. It scores labels
one to one: all 10 expected diagnostic labels were true positives, with 0 false
positives and 0 false negatives (precision 1.0, recall 1.0). A deliberately
wrong formatter label yields 0 true positives, 1 false positive and 1 false
negative. Clean reordered text produces no diagnostics. The unsupported syntax
case is inconclusive, and its diagnostic contains only the code and path; the
synthetic translated bodies do not appear in returned diagnostics.

Run the replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/interpolation-formatter-corpus.test.ts --maxWorkers=1
```

The check is offline and makes no runtime formatter calls. It does not set
external corpus results, evaluation thresholds, or release gates.
