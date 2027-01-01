# Sweep report value capture

`createSweepReporter` reads `admitted`, `reused`, and `failed` once when a
report arrives, then validates those captured values before consulting or
changing stream history. The captured admitted count drives both the complete
sweep measurement and any eligible alert; the captured failed count determines
whether the sweep is complete. A getter or invalid value that prevents a valid
snapshot clears that reporter's previous positive count and throws
synchronously, without recording a measurement or attempting an alert.

A valid zero count or incomplete sweep also resets continuity for that reporter.
Each reporter keeps independent, process-local history. Measurement errors and
rejected alert promises retain their existing behavior: an eligible alert is
still attempted when measurement recording throws, and failures are propagated
to the caller.
