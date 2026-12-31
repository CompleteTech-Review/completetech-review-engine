# TestPilot coverage loss by test

`compareTestpilotCoverageLossByTest` compares two independent per-test line maps, one built from the base report and one from the head report. The caller supplies explicit one-to-one line correspondences and test correspondences. This permits path renames and line shifts without guessing identity from paths, line numbers, or report contents. Each side is independently bound to its repository and immutable head; stale report bindings fail through `buildTestpilotLineMap`.

For each retained line and matched test, the comparison requires a report and instrumentation on both sides before making a coverage judgment. It distinguishes a missing report, an unmatched renamed test, a new head line, an uninstrumented line, a base-uncovered line, a head-uncovered line, and continued coverage. A covered base line that is explicitly uncovered at head counts as a loss. Shared coverage is evaluated per test, so another test covering the same line does not hide a loss. Every result retains `model_inferred`; coverage observations do not prove that a test passed or failed.

Offline replay uses the hand-labeled synthetic corpus in `fixtures/evaluation/testpilot-coverage-loss-by-test-v1/corpus.json` with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/testpilot-coverage-loss-by-test.test.ts --maxWorkers=1
```

The reported precision and recall are fixture scores only, not production floors. The comparison is not wired to trusted production collection and never executes tests from a reviewed repository. Production report authentication, complete base/head collection, and a production evaluation floor remain open for the owning integration and evaluation teams.
