# ResilienceGuard deterministic baseline corpus v1

This synthetic, independently labeled corpus exercises `validateRetryPolicies` on
normalized records. It contains no production data. The same retry policy at the
same path and line changes from retryable in `rev1` to terminal in `rev2`; `rev3`
removes the retry. Other cases cover an unrelated terminal classification, explicit
unknown evidence, and two affected policy locations. Case IDs and literal expected
source coordinates are part of version 1; use a new version for incompatible changes.
The validator already supported these checks before this corpus was added.

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/resilience-guard-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Every case is required by ID. The test compares the complete diagnostic multiset,
including codes and ordered sources, with the literal labels, so missing cases,
extra diagnostics, and an empty corpus fail. It separately scores terminal-retry
diagnostics by policy repository, revision, path and line, counting repeated
locations individually. True positives are matched locations, false positives are
unmatched actual locations, and misses are unmatched expected locations. Precision
is TP/(TP+FP) and recall is TP/(TP+misses); an empty denominator is reported as
null. Unknown diagnostics are compared and counted separately, not treated as
terminal positives or proof of a clean policy. A deliberately moved expected label
must create both a false positive and a miss. The current labels yield 3 true
positives, 0 false positives, 0 misses, precision 1 and recall 1, with 2 expected
and 2 actual unknown diagnostics.

This measures only this small offline deterministic baseline on synthetic normalized
inputs. It does not evaluate extraction, snapshot authentication, the model or the
full specialist, and is not a quality floor or production gate. The companion
evaluation repository, live pipeline evaluation, and owner decisions on a per-agent
floor and regression gate remain open.
