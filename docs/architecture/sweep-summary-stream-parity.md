# Sweep summary stream parity

`summarizeRecoverySweep` in `packages/observability/src/recovery-sweeps.ts` is a
passive reducer that computes per-sweep missed counts and two-positive
eligibility when given an explicit `consecutiveWithPrevious` boolean.
`createSweepReporter` in `packages/observability/src/sweep-reporter.ts` wraps
that rule in a process-local, single-stream callback that records a
`RecoverySweepSummary` and invokes an alert callback on eligible sweeps.

The suite in `packages/observability/test/sweep-summary-stream-parity.test.ts`
checks that both implementations agree over whole ordered synthetic streams.

## Verification command

Run only the parity suite with a single worker:

```bash
pnpm --filter @ctr/observability exec vitest run test/sweep-summary-stream-parity.test.ts --maxWorkers=1
```

## What is verified

1. **Bounded synthetic table.** Eleven ordered streams cover zero-work sweeps
   (empty, reused, unresolved, and snapshot-mismatch outcomes), mixed admissions
   and reused heads, single failed inventories, long positive streaks with
   overlapping pairs, interruptions on either side or both sides of a positive
   sample, zero-work interruptions, and multiple streaks separated by gaps.
2. **Dual translation and independent oracle.** Each complete inventory is
   translated into both `RecoverySweep` (with explicit outcomes) and
   `SweepReport` (mapping `unresolved` and `snapshot-mismatch` into non-missed
   `reused` count and `failed: 0`). Any failed inventory maps to
   `{ evidence: 'incomplete' }` and `failed > 0`. An independent loop counts
   adjacent complete positive pairs and asserts exact equality against every
   reducer summary, every captured measurement, and every alert attempt.
3. **Explicit continuity and restarts.** The reducer always receives an
   explicit `consecutiveWithPrevious` flag (`false` at index `0` and after a
   simulated restart). A new reporter instance created after a simulated restart
   does not inherit continuity from the previous instance.
4. **Interleaved reporter isolation.** Two reporter instances receive
   interleaved sweeps awaited in stream order. Each instance's measurements and
   alert attempts match only its own stream's reducer chain and independent pair
   count.
5. **Local OpenTelemetry sink.** A mixed stream wired through
   `createRuntimeMeasurements` and `InMemoryMetricExporter` records only complete
   sweep counts (including zero-work sweeps, excluding failed inventories) with
   zero invalid measurements, while firing alerts for each adjacent complete
   positive pair.

## Evidence limits

This suite runs offline with synthetic sweeps, awaited in-order calls, and local
in-memory sinks only. It does not prove:

- persistence or continuity across real process restarts, crashes, or missed
  reports;
- deduplication or ordering across competing worker processes or schedulers;
- production inventory completeness, admission correctness, or live GitHub
  behavior;
- live OTLP export, histogram scraping/dashboards, or real alert delivery to a
  configured notification destination.

Production scheduling, durable continuity, export verification, and alert
routing remain open under #298 and the operational boundaries documented in
[open-pr-sweep.md](open-pr-sweep.md).
