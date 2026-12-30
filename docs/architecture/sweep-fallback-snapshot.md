# Open PR sweep fallback snapshots

Each scheduled sweep gives the report callback and its fallback error handler a
separate shallow copy of the completed `SweepResult`. A reporter may mutate its
argument before throwing or rejecting; those changes cannot alter the counts
handed to `onReportError`. The sweep result is fixed numeric data, so a shallow
copy preserves the complete report independently for both callbacks.

The scheduled coordinator still holds its in-flight guard through reporting and
fallback handling. A held fallback skips interval ticks, and the next eligible
tick starts a new sweep after fallback completion. A failed report is handed to
the fallback once. Manual `run()` results are returned directly and are not
affected by scheduled callback mutations.

The fake timer test exercises admitted and reused heads, an inventory failure,
synchronous throws, rejection after mutation, a held fallback, later recovery,
and an unchanged manual result. This verifies the offline coordinator behavior;
it does not establish production inventory, alert delivery, or cross-process
ordering.
