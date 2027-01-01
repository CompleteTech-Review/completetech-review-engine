# JourneyWise mandatory checkout paths v1

The ten hand-labelled cases in
`fixtures/evaluation/journey-mandatory-paths-corpus-v1/corpus.json` share one
synthetic checkout. From `cart`, both delivery and pickup require the `review`
screen. Confirming that screen emits `order_reviewed` on the way to payment.
Each case starts with the common edges plus any `existing` edges. The head
also includes the case's `added` edges.

The replay projects each revision into states and conditioned edges for
[`compareJourneyRequiredStepBypass`](../architecture/journey-required-step-bypass.md)
and action transitions with explicit event lists for
[`compareJourneyEventPathCoverage`](../architecture/journey-event-path-coverage.md).
An empty list means the action emits nothing. The screen checker receives the
unknown condition directly. The event checker has no condition field, so the
replay marks that flow incomplete. Both results must be inconclusive and the
case is excluded from scoring.

## Cases and witnesses

- The express shortcut skips both obligations. Adding the event to that
  shortcut leaves only the screen bypass. Shipping directly from the review
  screen leaves only the event bypass.
- A shortcut to payment affects both terminals. A separate case pairs an old
  delivery bypass with a new screen bypass for pickup.
- Two equally short pickup routes test different tie breakers. The screen
  checker picks `card` before `wallet` by state ID. The event checker picks
  `balance` before `saved_card` by action ID. The longer billing route loses
  even though `add_card` sorts first.
- Three clean controls cover an unchanged graph, a wallet branch preserving
  both obligations and a shorter route to an already bypassable terminal.
  The last case still has a `pre-existing` screen finding.

The fixture gives the expected state sequence for each screen bypass and
action sequence for each event bypass. Replay checks each witness from the
start to the named terminal against the head edges, including continuity,
avoidance of the screen or event, and stability under reversed input order.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-mandatory-paths-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All 12 tests passed. The scorer matches `new-reachability` findings and
`event-bypassable` diagnostics one to one by case, obligation, target and
terminal within the checkout flow. It checks pre-existing findings separately.

| Obligation       | Terminal | True positives | False positives | Misses | Precision | Recall |
| ---------------- | -------- | -------------: | --------------: | -----: | --------: | -----: |
| `review`         | delivery |              3 |               0 |      0 |         1 |      1 |
| `review`         | pickup   |              3 |               0 |      0 |         1 |      1 |
| `order_reviewed` | delivery |              3 |               0 |      0 |         1 |      1 |
| `order_reviewed` | pickup   |              2 |               0 |      0 |         1 |      1 |

All six screen labels and five event labels matched. Changing the expected
express terminal from delivery to pickup for each obligation produces one
false positive and one miss per obligation. Precision and recall both fall
to 5/6 for screens and 4/5 for events. Duplicating an observation adds one
false positive and leaves recall at 1.

These local `model_inferred` results cover synthetic graphs only. They do
not establish real user behavior, live event delivery or JourneyWise agent
quality. External corpus replay, an owner-approved floor and a manifest or
prompt regression gate remain open.
