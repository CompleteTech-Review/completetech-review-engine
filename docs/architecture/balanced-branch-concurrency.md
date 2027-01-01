# Balanced branch concurrency isolation

`packages/review/test/balanced-branch-concurrency.test.ts` exercises two
overlapping calls to `runBalancedWorkflowSmoke` using one shared parsed
`WorkflowDocument` loaded from `docs/examples/workflow-balanced-v1.json`.
It verifies that opposite verification decisions, a rejected verifier on one
branch, and a failed decision on one branch do not alter the other run's graph,
ledger, trace, replay state, or content digest, and that the shared document
remains unchanged and reusable.

## Fixtures

Two committed evaluation diffs are paired with distinct synthetic revisions and
standard outputs so cross-branch contamination is immediately detectable:

| Fixture id               | Revision               | Diff path                                       | Synthetic standard output                 |
| ------------------------ | ---------------------- | ----------------------------------------------- | ----------------------------------------- |
| `behavioral-lazy-loader` | `behavioral-intake-v1` | `fixtures/evaluation/behavioral-v1/change.diff` | `behavioral-lazy-loader: standard output` |
| `markdown-list-spacing`  | `markdown-intake-v1`   | `fixtures/evaluation/markdown-v1/change.diff`   | `markdown-list-spacing: standard output`  |

No live inference, network access, timing benchmarks, or sleeps are used.
Handler ordering is controlled solely with deterministic deferred promise
barriers.

## Scenarios covered

Each concurrent pair is compared field-for-field (`status`, `trace`, `replay`,
`contentDigest`) against isolated single runs using the same document, fixture,
and handler outcomes:

1. **Opposite decisions, bypass finishes while verifier is held open**: both
   runs pause at `decide`; the verify branch proceeds into `verification` and is
   held open while the bypass branch decides `false`, rewrites its local graph
   to bypass `verify`, and completes; then the held verifier completes.
2. **Opposite decisions, bypass decides first while verify decision is held
   open**: the bypass branch resolves `false` and finishes before the verify
   branch's `decide` callback resolves `true` and runs verification.
3. **Verifier rejection on one branch, bypass completes**: exercised in both
   orders—first holding the verifier open while the bypass branch finishes before
   throwing, and second rejecting the verifier before the bypass branch decides.
   The rejecting branch records `verify` as failed and prevents `finish`; the
   bypass branch completes with the bypass graph digest.
4. **Failed decision on one branch, verifying branch finishes**: one branch
   throws from `decide` while the other branch's verifier is held open. The
   failed-decision branch stops after `standard` with `verify` still ready and
   never calls its verification handler, while the verifying branch finishes
   with the full graph digest.

In every scenario the suite asserts that each handler sees only its own
branch's `revision`, `diff`, and `standardResult`, that bypass or failed
decisions never invoke `verification`, that the shared parsed document still
matches its initial snapshot, and that a subsequent clean run reuses the same
document successfully.

## Run offline

```bash
pnpm --filter @ctr/review exec vitest run test/balanced-branch-concurrency.test.ts --maxWorkers=1
```

## Boundaries and open items

This test covers only the in-memory synthetic `runBalancedWorkflowSmoke`
runner and its callback wiring. Runtime behavior is unchanged. It does not
exercise live model providers, durable workflow execution, routing policy,
canonical registry resolution, or production concurrency guarantees. Verifier
escalation rules and real corpus evaluation remain open owner decisions.
