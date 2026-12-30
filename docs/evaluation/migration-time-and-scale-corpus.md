# Migration time and decimal scale corpus v1

`packages/evidence/test/fixtures/evaluation/migration-time-and-scale-corpus-v1/corpus.json` is a six-case fictional corpus for replaying `compareMigrationTimePrecision` and `compareMigrationDecimalCapacity` together. Labels are authored in the fixture independently of detector output and use the full schema, table, column, and loss kind as identity. The ledger case increases decimal precision from 12 to 16 while integral capacity falls from 10 to 8 digits, and reduces timestamp precision from 6 to 3. A second case isolates fractional scale loss, and another checks repeated names in separate schemas. The safe-widening case is a clean control.

The replay matches every expected loss one to one, checks source attribution, verifies all six case IDs, and checks that a deliberately changed label produces one miss and one extra result. Temporal zone semantic changes produce `time-precision-incomparable`; unresolved dialect defaults produce `time-precision-unknown`. Both are reported as unavailable evidence and excluded from successful comparison metrics. Incomparable changes are never counted as temporal precision losses.

On the three measured cases plus one clean control, the replay records **4 true positives, 0 false positives, and 0 false negatives**. Precision is **4/4 = 1.00**; recall is **4/4 = 1.00**. The denominators are respectively all four observed loss results and all four independently labeled losses. The two unavailable cases are listed separately and contribute neither observations nor labels to those denominators. The clean control contributes its zero expected labels to the false-positive check.

Run locally from the repository root with:

```bash
. ~/tools/env
pnpm --filter @ctr/evidence exec vitest run test/migration-time-and-scale-corpus.test.ts --maxWorkers=1
```

This is a small synthetic replay of caller-normalized metadata. It does not parse SQL, resolve dialect defaults, inspect stored values, execute migrations, or establish data loss in a live database. The result is not evidence for a per-agent quality floor; choosing such a floor and changing a CI gate remain owner decisions.
