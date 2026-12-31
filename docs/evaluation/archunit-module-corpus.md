# ArchGuard module attribution corpus v1

This offline corpus measures whether ArchGuard attributes a normalized ArchUnit
failure to the caller supplied module during a multi-module refactor. The
fixture hand-labels the requested module, rule identity, report artifact set,
and whether the evidence justifies promotion before the test replays any case.
All reports are synthetic JUnit XML normalized through `normalizeJunit`; replay
uses `assessArchUnitModuleEvidence`. No Java tooling runs.

The before head has one failure owned by `core`; the moved head keeps the same
one-failure total but moves ownership to `api`. Reversing report order leaves
the result unchanged. The corrected head has passing namesakes. Additional
cases cover a passing target with a failing namesake in another module,
overlapping matching artifacts in one module, and an incomplete report set.

Run from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/archunit-module-corpus.test.ts --maxWorkers=1
```

The six hand-labeled cases produce two justified promotions. One-to-one scoring
measures TP 2, FP 0, misses 0, precision 1.00, and recall 1.00. A deliberate
module-label change produces TP 1, FP 1, misses 1, precision 0.50, and recall
0.50, demonstrating that the scorer detects label drift. State and artifact
assertions also check all six cases, including the four cases that must not be
promoted.

This corpus measures deterministic module attribution for these synthetic
inputs. It is not a representative quality estimate or a specialist model
evaluation, and it does not establish a quality floor or a production gate.
