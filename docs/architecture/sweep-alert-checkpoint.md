# Sweep alert continuity checkpoints

`createSweepReporter` keeps its existing process local behavior unless a caller
opts into a checkpoint store. In checkpoint mode the caller supplies a stable
stream identity when constructing the reporter and supplies a sequence number
for every report. The sequence must be a nonnegative safe integer and must
increase by one for adjacent sweeps in that stream.

The store holds only the most recent sequence, whether its evidence was complete,
and its missed count when complete. A report is eligible for a consecutive
positive alert only when the stored checkpoint belongs to the same stream, is
complete and positive, and has sequence exactly one less than the current report.
Zero misses, incomplete evidence, missing state, gaps and repeated or stale
sequences break the pair. A storage error rejects the report and clears local
continuity. The current report checkpoint is saved before an alert callback is
invoked, so a rejected callback is observable but is not automatically retried.

Callers must serialize reports and assign sequence numbers from one explicitly
ordered, non-overlapping stream. The store must provide the persistence and
atomicity appropriate for that caller; the reporter does not coordinate multiple
writers. Checkpoints preserve alert eligibility across process restarts, but do
not make external notifications exactly once. They do not schedule sweeps, retry
alerts, or prove that a callback reached an external destination.
