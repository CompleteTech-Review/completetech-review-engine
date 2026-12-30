# Fast workflow dispatch corpus

`fast-dispatch-corpus.test.ts` executes the committed
[`workflow-fast-v1.json`](../examples/workflow-fast-v1.json) graph through
`dispatchWorkflowNode`, using the existing scanner and specialist handler factory.
The two deterministic synthetic inputs represent a clean concise change and a
concise change with one finding. A pinned fixture inventory admits
`fixture-specialist` at manifest version `1.0.0`; the recording router verifies
`fixture-fast`, and the model-free review callback returns the fixture findings.

For both cases the test advances the completion ledger and dependency outputs
through `finish`, checks the exact workflow and review identities, the admitted
40-character head, the configured 30,000 ms timeout and 100,000 micro-USD node
ceiling, and one targeted review. The scanner callback is a spy and must not run.
Replaying the completed review returns `already_completed` without another
callback. Separate failure cases cover missing inventory and a throwing specialist;
the failed ledger record prevents finish from running.

This is an offline dispatcher corpus with synthetic identities and findings. It
does not register a preset, establish routing policy, resolve a live manifest,
call a model or scanner, or establish mandatory-discipline coverage, operational
limits, approval or publication. The fixture and example remain illustrative.

Run from the repository root:

```sh
pnpm --filter @ctr/worker exec vitest run test/fast-dispatch-corpus.test.ts --maxWorkers=1
```
