# Independent dual abstention corpus

[`dual-abstention-corpus.test.ts`](../../packages/model-registry/test/dual-abstention-corpus.test.ts)
replays the versioned synthetic cases in
[`dual-abstention-v1/corpus.json`](../../fixtures/evaluation/dual-abstention-v1/corpus.json)
through the pinned independent dual workflow fixture and `runIndependentDualSmoke`
in concurrent mode. Cases cover two abstentions, an abstention paired with agreement
or disagreement, and unanimous agreement and disagreement controls.

Each case uses distinct trusted synthetic model and vendor selections. A shared vendor
control proves rejection before either callback starts. Deferred callback results vary
settlement order independently from the explicit completion ledger order. Assertions
cover core's all-strategy outcome, vote counts and predecessor/agent attribution, the
decision vote summaries, and graph finish readiness. An explicit abstention produces a
complete consensus record; a rejected turn is recorded as failed and prevents consensus
and finish.

Run the focused suite with
`pnpm --filter @ctr/model-registry exec vitest run test/dual-abstention-corpus.test.ts --maxWorkers=1`.
This is synthetic offline corpus coverage. It makes no provider calls, does not change
voting rules, and does not establish live vendor identity or production authorization.
