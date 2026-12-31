# Synchronize timer driver

`SynchronizeTimerDriver` connects the persisted
`SynchronizeRecoveryCoordinator` to an injected clock and timer scheduler. New
observations use the supplied quiet interval, which defaults to 90 seconds. Each
pending state schedules its stored deadline; recovery schedules the remaining
duration from the injected clock and runs overdue deadlines immediately.

Timer callbacks always call `coordinator.release` with the captured state and
current clock value. The coordinator checks the transaction's current state, so
early delivery, duplicate delivery, and callbacks left over from a superseded
observation cannot create an intent for an ineligible head. Early delivery
reschedules the same deadline. Timer registration does not enqueue work; it only
records the coordinator's transactional intent.

`stop` prevents later callbacks from starting a release, clears each registered
timer once, and shares one shutdown completion across every caller. All callers
wait until releases already in flight settle; a rejected release does not prevent
the drain from finishing. Observations and recovery registrations that finish
after shutdown starts cannot install new timers. A replacement driver can recover
the persisted pending deadline, while stale callbacks from the stopped driver
cannot release it.

The fake-time suite covers a
burst spanning a driver restart, an overdue recovered deadline, early and stale
callbacks, duplicate delivery, separate pull requests in one repository, and
storage commit failure followed by recovery. The stop-drain suite drives concurrent
shutdown callers, deferred and rejected releases, early wakeups, and observations
that settle during shutdown.

This remains an offline scheduling adapter. The store must provide atomic state
and intent writes and serialize transitions by scope. Production startup,
durable timer infrastructure, actual enqueueing, model execution, webhook
authentication and live GitHub behavior are outside this component.
