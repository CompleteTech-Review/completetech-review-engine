# Parallel turn history replay

The worker model node dispatcher gives a fresh turn the shared base only. A
continued turn receives the transcript saved for its one declared predecessor.
The bounded in-memory store can be restored with material pinned to the same
tenant, run and head, while the workflow ledger pins the document key, version and
content digest for each replay.

`apps/worker/test/parallel-turn-history-replay.test.ts` uses a synthetic branching
graph with two simultaneously ready fresh turns and an independent continued
successor for each. Deterministic deferred executor promises complete the fresh
siblings in both orders. The captured executor requests are decoded to verify that
each successor sees its own predecessor transcript and neither sees the other
branch. The test restores both predecessor materials into a new dispatcher and
replays under the same ledger pins, then checks that fresh requests contain neither
prior branch's output. Returned stage results contain bounded status metadata only;
the transcript remains private to the executor context.

The focused cases also return a mismatched model revision and head from the
synthetic executor and cancel a request while its executor promise is pending.
Each produces a failed terminal record without exposing transcript content or
storing a late result. These tests cover offline dispatcher behavior; durable
cross-process transactions and live provider inference remain outside this
adapter's evidence. Model schema, prompt policy and external inference are
unchanged.
