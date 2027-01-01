# Handler route loops corpus v1

This local synthetic corpus evaluates `analyzeRetryErrorRouteCycles` in
`packages/evidence/src/retry-error-route-cycles.ts` against hand-labeled defect
and clean PR cases. The seven cases cover a self-loop, a multi-handler cycle
paired with a disconnected acyclic component, repeated rendered error labels on
distinct edges, reversed input order, converging branches that terminate at a
terminal error class, a sibling-handler cycle guard that checks exact witness
and source locations, and a bounded clean policy.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/handler-route-loops-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test asserts the full case inventory, compares every complete result
(`checkerVersion`, `evidenceLevel`, `cycles`, and `diagnostics`) against the
corpus labels, and verifies that reversing the route input order for the
reversed-order case produces the identical output. Exact-match scoring runs
within each PR on `(policyId, witness, sources)` and yielded:

- Baseline: 5 true positives, 0 false positives, 0 misses, precision 1.00,
  recall 1.00.
- Duplicate cycle injected in one PR: 5 true positives, 1 false positive,
  0 misses, precision 0.83 (`5/6`), recall 1.00.
- True cycle dropped from one PR: 4 true positives, 0 false positives,
  1 miss, precision 1.00, recall 0.80.
- Sibling handler witness/source substituted for the expected cycle: 4 true
  positives, 1 false positive, 1 miss, precision 0.80, recall 0.80.

This corpus measures only exact cycle detection and diagnostic output for
caller-normalized synthetic inputs. It does not inspect source files or runtime
retry behavior, run the replay harness or external evaluation repository, or
set per-agent quality floors or CI regression gates. Those external artifacts
and owner decisions remain open.
