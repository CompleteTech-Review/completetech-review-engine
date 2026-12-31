# Prometheus alert hold phase corpus v1

The versioned fixture at `fixtures/evaluation/alert-hold-phase-corpus-v1/corpus.json`
replays `comparePrometheusAlertTestTiming` using hand-labeled evaluation ticks. A
5,000 ms cadence with a 4,000 to 6,000 ms hold change makes the 5,000 ms tick
eligible before the change and moves eligibility to 10,000 ms after it. The fixture
starts one continuous true interval at 20,000 ms, labels equality at the old first
eligible tick as newly unreachable, and replays the first new eligible tick and the
next aligned tick as reachable. A separate 5,100 to 5,900 ms hold change stays within
the same 5,000 ms tick count and produces no finding.

Two `LatencyHigh` rules in separate groups exercise identity resolution. Their
underspecified shared-name case is inconclusive for both groups. A separate firing
case without a cadence is also inconclusive; both are reported separately from clean
scoring. The no-alert case does not establish a previously reachable firing
expectation. The replay asserts exact result attribution, and scores complete
findings one to one by file, group, alert and case ID. The complete local cases have
two true positives, zero extras and zero misses (precision 1, recall 1). Inconclusive
cases are excluded from those denominators.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/alert-hold-phase-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This synthetic replay uses normalized timestamps only. It does not invoke promtool,
evaluate PromQL, or simulate production notifications. It does not set release
thresholds or establish external evaluation results.
