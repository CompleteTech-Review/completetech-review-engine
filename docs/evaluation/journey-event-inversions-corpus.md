# JourneyWise event inversions corpus v1

Run the [fictional traces](../../fixtures/evaluation/journey-event-inversions-corpus-v1/corpus.json)
from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-event-inversions-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Booking and renewal share three call sites. Only booking by card swaps
`charged` and `confirmed`. Booking by voucher and renewal by card keep their
order, and all three branches retain their event counts. A second positive
swaps two `validated` calls on lines 14 and 27.

The two clean cases insert `authorized` or move two calls to new lines
without changing the event order. A new line number changes the call-site
identity, so only the two stationary calls remain comparable in the relocation case.

The replay checks each reported pair against the branch's `sequence` values
in both revisions. Each hand-authored label matches once by case, flow, state,
action, diagnostic code, evidence level and both ordered pairs of event, path
and line. Duplicate observations count as extras.

| Expected labels                                  | True positives | False positives | Misses |  Precision |     Recall |
| ------------------------------------------------ | -------------: | --------------: | -----: | ---------: | ---------: |
| Original                                         |              2 |               0 |      0 | 2/2 (100%) | 2/2 (100%) |
| One expected action changed from card to voucher |              1 |               1 |      1 |  1/2 (50%) |  1/2 (50%) |

Identical repeated calls, tied sequences, incomplete traces and incomplete
inventories each yield `inconclusive` and stay outside the score. This measures
[`compareJourneyEventOrderDrift`](../architecture/journey-event-order-drift.md)
on normalized inputs only. Source extraction, live journeys, the external
corpus, a JourneyWise quality floor and regression gates remain outside this replay.
