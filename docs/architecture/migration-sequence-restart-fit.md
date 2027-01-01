# Migration sequence restart fit

`compareMigrationSequenceRestartFit` checks explicit restart values against caller supplied inclusive ranges of occupied integer keys. The caller supplies surviving unique integer columns, their direct sequence bindings, migration source locations, and an occupancy snapshot tagged with the same migration ID. A matching value reports the restart, exact range, column, sequence, and source. Arithmetic uses decimal strings and `BigInt`, so values are not rounded through JavaScript numbers.

Missing or ambiguous direct bindings and stale, incomplete, or range-missing snapshots are inconclusive. Inputs are bounded to 10,000 columns, bindings, restarts, or ranges, and evidence is capped at `static_tool`. The helper is offline: it does not open a database and does not predict later sequence inserts.
