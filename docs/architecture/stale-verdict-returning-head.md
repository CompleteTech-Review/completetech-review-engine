# Stale verdicts when a head returns

The standalone regression in
[`packages/review/test/stale-verdict-returning-head.test.ts`](../../packages/review/test/stale-verdict-returning-head.test.ts)
replays a pull request moving from commit A to B and back to A with
`planStaleReviewDismissals` and `recheckStaleReviewDismissals`.

The fixture includes an undismissed app verdict on A, a previously dismissed
verdict, an app verdict published while the head was B, a human verdict, and an
app review with no publication receipt. At B the planner selects the receipted
verdicts on A. Rechecking that earlier selection against a fresh A observation
returns no candidates because those verdicts are now on the current head. A
fresh plan on A selects only the two receipted B-era verdicts. The dismissed,
human, and unreceipted reviews remain excluded. A fresh recheck can narrow its
selection when one selected review disappears and another is dismissed; it
cannot add an ID. Shuffled inventory order preserves this fixture's eligible
set, and an incomplete read requires replanning.

## Limits

This is offline evidence for pure planning and recheck behavior. It does not
call GitHub, perform a dismissal, prove receipt authenticity or inventory
completeness, or make the read and a future write atomic. A production caller
must obtain trusted current receipts and complete observations, bind the
authorized repository and pull request, and revalidate and reconcile at its
write boundary. The test does not establish live GitHub behavior or prevent a
head or review state from changing after recheck.
