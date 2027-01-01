# Open-PR sweep stream isolation

`apps/worker/test/sweep-stream-isolation.test.ts` schedules two independent
`createOpenPrSweep` coordinators against one measurement sink. Each coordinator
has its own `createSweepReporter` and notification recorder. Interleaved positive
results demonstrate that the second positive result in one stream can alert only
that stream, even when the other stream also has positive misses.

The fixture holds one stream's alert callback while the other stream reports an
incomplete inventory, a reused head, and then two newly admitted heads. Its fake
timers verify that held reporting skips that coordinator's busy ticks, the other
coordinator continues, and stopping the held coordinator does not stop the other.
The recorded observations include complete counts and an incomplete observation
with no count. Only aggregate summaries reach the shared measurement sink; IDs
remain in the synthetic inventory and are absent from metrics.

This verifies process-local reporter ownership and scheduler behavior with the
existing page/read and enqueue contracts represented by offline fixtures. It does
not establish durable streaks or coordination after restart or across processes,
production scheduling, exported telemetry backend behavior, or delivery to a real
notification destination. Production inventory, admission, and notification wiring
still need their own integration evidence.
