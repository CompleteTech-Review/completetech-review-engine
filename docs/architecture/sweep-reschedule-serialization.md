# Open-PR sweep reschedule serialization

Each `createOpenPrSweep` coordinator owns one scheduled-run guard shared by all
registrations made through its `schedule` method. A tick acquires the guard before
starting the sweep and keeps it through the report callback or its fallback. Stopping
a timer clears future ticks but does not release the guard or cancel in-flight work;
a replacement timer skips ticks until that work settles. A fallback rejection also
releases the guard, so a later tick can recover. Manual `run()` calls retain their
existing semantics: they reject while another sweep is running, but do not acquire
the scheduled reporting guard. Separate coordinators have independent guards.

This is a process-local guarantee. It serializes reports only when callers use the
same coordinator instance; it does not coordinate separate instances or processes
and does not persist reporting state across restarts. Shared durable admission remains
responsible for avoiding duplicate work across processes.
