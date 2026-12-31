# Delivery schedule port binding

`startDeliverySchedule` in `apps/worker/src/delivery-schedule.ts` captures and binds
every injected dependency once when the schedule starts instead of reading members
from `input` or `input.clock` across awaits or during shutdown.

## Captured ports and settings

At startup, the scheduler reads each `DeliveryScheduleInput` field once:

- **Clock** (`clock.now`, `clock.setInterval`, `clock.clearInterval`): bound to the
  original `clock` receiver so later replacement of `input.clock` or its methods
  cannot redirect timestamps or interval teardown. Shutdown clears exactly the
  interval handle returned by the original `setInterval` call.
- **App listing reader** (`readListing` or `list`): bound to `input`. The
  completeness-aware `readListing` preference is fixed at startup; removing or
  attaching `input.readListing` later has no effect on active or future ticks.
- **Status sink** (`sink.record`): wrapped with its bound receiver so per-app sweeps
  continue recording to the original sink even if `input.sink` or `sink.record` is
  replaced mid-run.
- **History, claim and optional alert callbacks** (`readHistory`,
  `claimAndRedrive`, `notifyAlert`): bound to `input`. An omitted `notifyAlert`
  remains omitted for the lifetime of the schedule.
- **Backoff policy** (`baseDelayMs`, `maxDelayMs`): captured as values at startup so
  later mutations cannot bypass or suppress retry eligibility.
- **Metrics sink** (`metrics.record`): bound to the original `metrics` receiver.
  Synchronous throws and rejected promises continue to be isolated per outcome so
  remaining outcomes, apps and future ticks proceed.

## Scope and rollback

The five-minute cadence, sequential `review` then `planner` execution order, retry
policy, alert-condition counting and shutdown draining are unchanged. No GitHub
transport or new dependency is introduced. Roll back by reverting the binding change
in `apps/worker/src/delivery-schedule.ts` and removing the associated test suite,
this note and changeset.
