# LocaleGuard nested call counts corpus v1

Each [fixture](../../fixtures/evaluation/nested-call-counts-corpus-v1/) pairs
synthetic parsed i18next calls with independently written labels. The French and
German translations share the same English source. All three contain five calls
and preserve the number of references from each message to each target key.

| Message                  | Target               | Seat row | English | French | German |
| ------------------------ | -------------------- | -------: | ------: | -----: | -----: |
| `checkout:order.summary` | `travel:seat.label`  |        4 |       2 |      1 |      2 |
| `checkout:order.summary` | `travel:seat.label`  |        7 |       1 |      2 |      1 |
| `checkout:order.summary` | `upgrade:seat.label` |        4 |       1 |      1 |      1 |
| `receipt:order.summary`  | `travel:seat.label`  |        4 |       1 |      1 |      1 |

French drops one call for row 4 and repeats one for row 7. Both bindings still
appear. The two unchanged French groups isolate the target and message namespaces.
German preserves every binding despite changes to call order and the order of
both outer and nested argument keys.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/nested-call-counts-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test runs [`compareI18nextNestingMultiplicity`](../architecture/i18next-nesting-multiplicity.md)
and compares the entire result with each fixture. This includes the validator
version, evidence level, status, locales, namespaces, path segments, normalized
arguments and binding ID, both counts and sorted source and target locations.

The scorer matches each definite regression to at most one exact label.
The replay measured **2 true positives, 0 extras and 0 misses**. Precision
was 2 / (2 + 0) = 1.00 and recall was 2 / (2 + 0) = 1.00. The six unchanged
groups are clean controls. Any regression reported on a control counts as an
extra. Changing the repeated call's label from row 7 to row 8 leaves one
match, one miss and one extra, giving 0.50 precision and 0.50 recall. Changing
only the count or target namespace produces the same scores.

Three cases are excluded from both denominators. Dynamic and unresolved
references leave an apparent loss of two calls uncertain. Incomplete source
and target parses respectively resemble a repeat and a drop. The test checks
all five `unknown` findings, including their reasons and provenance.

These results cover a small offline sample of parsed calls. They establish
neither runtime translation quality nor whole-agent performance. The companion
evaluation repository, owner-approved quality floor and regression gate remain
outside this replay.
