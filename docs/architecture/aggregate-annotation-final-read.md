# Aggregate annotation final read

When completion includes annotations, the aggregate check lifecycle verifies the
in-progress record before appending, waits for the annotation writer to finish all
batches, then reads and verifies the same record again before sending the terminal
update. The final read checks the check ID, stable name, head SHA, external ID,
dashboard URL, in-progress status and empty conclusion.

If the final read is unavailable or the record changed, the lifecycle keeps
`update_uncertain` and does not send a completion update. Cancellation after an
append may have started has the same uncertainty outcome. A later call on that
lifecycle cannot repeat the append; durable reconciliation remains the caller's
responsibility. With no annotations, the existing preflight read and direct update
sequence is unchanged.

The read and terminal update are separate GitHub operations, so a record can still
change after readback and before the update. This check narrows the interval but
does not provide atomicity or durable reconciliation. Offline lifecycle tests cover
multiple append batches, identity drift, competing completion, unavailable readback
and cancellation; they do not establish live GitHub behavior.
