# Probe schedule target cutover

`createProbeScheduleTargetCutover` is an internal, process-local controller for
replacing the target set of a running `createRuntimeProbeSchedule` instance.
Because `createRuntimeProbeSchedule` captures and snapshots its target inventory
at construction, target updates require an orderly cutover rather than mutating
an active schedule in place.

## Transition contract

- **Validate before disturbing:** `replace(config)` constructs the candidate
  schedule with `createRuntimeProbeSchedule` before stopping the active one.
  Invalid intervals, malformed references, or duplicate targets reject without
  aborting or restarting the active schedule.
- **Stop and wait for completion:** Before starting the replacement, the
  controller awaits the previous schedule's `stop()`, which aborts its signal
  and waits for both the bounded `result` (whether resolved or rejected) and
  tracked `completion` cleanup from `probeWithCompletion`.
- **Serialized transitions:** Concurrent `replace()` calls are queued in order.
  A replacement never starts until the preceding schedule has stopped and its
  tracked completion has settled.
- **Terminal shutdown:** `stop()` marks the controller stopped synchronously,
  prevents any queued or subsequent `replace()` from starting a new schedule,
  and waits for the active schedule's stop and tracked completion.

## Caller ownership and boundaries

The caller owns selecting the approved, tenant-bound exact model-version target
list, deciding the cadence, and ensuring a single active scheduler per deployment
scope. This controller performs no registry reads, tenant authorization,
model approval, or fallback-order changes. Existing `effectiveFallbackPriorities`
and `decideFallbackSubstitution` ordering remain untouched.

## What remains disabled and open

Service startup and all live probing remain disabled. Durable scheduling,
multi-replica coordination, production health readback, gateway integration,
and live provider probe evidence remain open outside this internal controller.
