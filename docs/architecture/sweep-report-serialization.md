# Open PR sweep report serialization

The scheduled coordinator keeps one scheduled run in flight through its sweep,
report callback and, if reporting throws or rejects, the fallback error handler.
Interval ticks during any of those steps are skipped. Once both reporting paths
finish, the next eligible interval can start a new sweep. Stopping the timer
prevents later ticks but does not cancel a sweep or callback already in flight.

Manual `run()` calls retain their existing behavior: the coordinator rejects a
manual or scheduled sweep while another sweep itself is running. The scheduled
guard additionally covers reporting so a slow callback cannot overlap a later
scheduled report. Consecutive-miss tracking remains owned by the existing
reporter; skipped ticks do not create results and do not change its sequence.

The offline fake timer tests hold successful reporting, rejected alert delivery
and fallback handling across multiple intervals. They verify that scheduled
admission and reporting stay serialized, each failed report reaches the fallback
once, the schedule recovers on a later eligible tick, and stopping during a held
report prevents restart. These tests use synthetic inventory and callbacks. They
do not establish production cadence, live telemetry or alert delivery, durable
ordering across process restarts, or coordination between worker processes.
