# Scheduled open PR sweep reporting fixture

`apps/worker/test/scheduled-miss-reporting.test.ts` connects the real
`createOpenPrSweep` scheduler to `createSweepReporter` from `@ctr/observability`.
Fake timers advance the scheduler through controlled inventories, and a local
measurement sink captures complete sweep counts. The sequence includes newly
admitted heads, reused heads, and a failed enumeration followed by recovery. The
fixture checks that complete sweeps record exact counts, including zero, while an
incomplete sweep records no sample and breaks consecutive positive continuity.

The recording alert callback rejects one notification. The scheduler hands the
same result and error to `onReportError` once, does not replay the report, and
continues to later scheduled sweeps. The test stops its interval and restores real
timers after each run.

This is a process-local fixture. The reporter starts without prior history, keeps
its streak only in memory, and requires one ordered reporting stream. The sink and
alert callback are in-memory test doubles; they do not verify exported telemetry,
delivery to an actual notification destination, cross-process coordination, or
continuity across restarts. No production cadence or service connection is
configured by this test.
