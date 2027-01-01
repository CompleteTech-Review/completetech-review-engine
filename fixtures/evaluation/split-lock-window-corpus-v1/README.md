# Split-Lock Window Evaluation Corpus v1

This fixture corpus evaluates `compareSplitCriticalSections` in `@ctr/evidence` against synthetic, caller-normalized check/update pair observations. Expected labels are authored independently of the implementation output.

## Scope

- All cases are static, normalized observations (`before` and `after` revisions).
- No threads are scheduled, no code is executed, and no runtime race is claimed to be reproduced.
- Every result carries `evidenceLevel: "model_inferred"`.
- Release thresholds, execution paths, and external evaluation repositories are unchanged by this corpus.

## Outcome Labels

Each case in `corpus.json` declares an independent `outcome` label:

- `window`: A determinate positive case. A lock held across both check and update in `before` is no longer common in `after`, the operations reside in distinct critical sections, and a concurrent writer targets the same state with `order: "between"`. Expects `status: "complete"` and an exact `split-lock-window` diagnostic with matching `pairId`, `stateId`, `lockId`, `checkOperationId`, `updateOperationId`, `writerOperationId`, moved `check`/`update`/`writer` source locations, and `evidenceLevel: "model_inferred"`.
- `no-window`: A determinate negative case. No new split-lock window is established (for example: concurrent writer is `outside` the interval, the pair was already split with no common lock `before`, or an outer common lock remains held across both sections). Expects `status: "complete"` and `diagnostics: []`.
- `unknown`: An uncertainty case. The comparison cannot determine whether a window was introduced (for example: atomic access or `order: "ambiguous"`). Expects `status: "inconclusive"` and `diagnostics: [{ "code": "inconclusive" }]`.

Precision and recall are scored strictly on determinate cases (`window` and `no-window`). `unknown` cases are counted and verified separately so uncertainty is never conflated with an observed window or a clean result.

## Cases

| Case ID                           | Outcome     | Purpose                                                                      |
| --------------------------------- | ----------- | ---------------------------------------------------------------------------- |
| `intervening-concurrent-writer`   | `window`    | Common lock released in split sections with a concurrent `between` writer.   |
| `relocated-source-positions`      | `window`    | Pair and writer identities preserved when check, update, and writer move.    |
| `outside-writer`                  | `no-window` | Concurrent writer occurs `outside` the check-to-update interval.             |
| `previously-split-pair`           | `no-window` | Pair had no common lock before, so no new split regression is introduced.    |
| `retained-outer-lock`             | `no-window` | Inner lock released, but outer common lock remains held by both operations.  |
| `atomic-access-inconclusive`      | `unknown`   | Atomic update access is unsupported and must remain `inconclusive`.          |
| `ambiguous-ordering-inconclusive` | `unknown`   | Concurrent writer ordering is `ambiguous` and must remain `inconclusive`.    |

## Running Locally

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/split-lock-window-corpus.test.ts --maxWorkers=1
```
