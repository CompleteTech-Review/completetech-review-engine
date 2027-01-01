# SpecTrace scenario rule moves v1

Four synthetic PRs in `fixtures/evaluation/scenario-rule-move-v1/corpus.json`
follow two scenarios titled “Send receipt” with stable IDs `paper` and `digital`.
Each case supplies decoded snapshots and an independently written expected result
for [`traceGherkinRuleTransfers`](../architecture/gherkin-rule-transfer.md).

| Case                     | Expected result                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `equivalent-backgrounds` | `paper` moves from `counter` to `kiosk` and keeps every inherited step in order.                                                       |
| `lost-and-gained`        | `digital` moves from `online` to `counter`. It loses `mailbox`, gains `printer` and keeps `signed-in` and `paid`.                      |
| `paired-moves`           | Both moves occur together. `digital` takes the old line of `paper`. Only `digital` changes setup and contributes a requirement link.   |
| `same-rule-edits`        | The counter background and scenario lines change. Both IDs stay in their original rules, so the result contains no transfers or links. |

Run from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/scenario-rule-move-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Vitest compares the complete output of each PR, including ordered steps and
requirement correlation. Each transfer must match the case ID, scenario ID and
ordered source and destination rule IDs. The second score includes only transfers
with `backgroundChanged: true` and also matches the lost, gained and retained steps
and the order-change flag. Each prediction can consume one expected label once.

| Positive label                 | True positives | Extras | Misses | Precision | Recall |
| ------------------------------ | -------------: | -----: | -----: | --------: | -----: |
| Rule transfer                  |              4 |      0 |      0 |      1.00 |   1.00 |
| Changed background on transfer |              2 |      0 |      0 |      1.00 |   1.00 |

Changing one background witness gives one extra and one miss, with precision and
recall of 0.50. Swapping the two scenario IDs in `paired-moves` leaves both rule
pairs intact but scores zero transfer matches in that PR. Repeating a correct
transfer prediction adds one false positive.

These scores cover only complete, synthetic rule-to-rule snapshots. The evaluation
assumes the supplied IDs, memberships and authorized links are accurate. It does
not parse or execute Gherkin, inspect live PRs or measure agent performance.
Resolved links remain `model_inferred`. The external corpus, owner-set quality
floors and regression gates are unchanged.
