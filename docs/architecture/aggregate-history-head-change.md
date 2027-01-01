# Aggregate check and result history across head changes

`packages/review/test/aggregate-history-head-change.test.ts` exercises the existing `projectResultHistory` and `createAggregateCheckLifecycle` interfaces together. Each complete snapshot retains prior agent results, marks results from older heads stale, and derives its conclusion from the required agents on the authoritative current head.

The test advances through four heads: a fully passing roster; one current result with the other required agent absent; a current blocking result with earlier successes still visible; and a fully passing roster while the prior blocker remains visible as stale. The existing `mapWorkflowStateToCheck` mapping is used to turn those projection outcomes into check conclusions. Missing current work maps to `action_required`, a current blocker maps to `failure`, and the full current roster maps to `success`.

Each head has an independent in-memory aggregate lifecycle and persisted check record. The test asserts queued, in-progress and completed writes, dashboard URLs, check ids, external ids, head SHAs and conclusions. The first lifecycle completes after the later heads to show that delayed completion retains its own identity. No publishing rule or network client is changed or exercised.

This is offline evidence for projection and lifecycle agreement. It does not prove live GitHub behavior or connect history reads to a production publisher.
