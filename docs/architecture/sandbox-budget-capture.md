# Offline sandbox budget and report capture

`createOfflineToolPackExecutor` accepts only four own budget properties:
`cpuMillis`, `memoryBytes`, `filesystemBytes`, and `timeMillis`. Each value must
be a positive safe integer. The executor reads each property once during
construction, freezes the explicit snapshot, and sends that snapshot with every
session request. Missing, inherited, extra, zero, fractional, or unsafe values
fail construction before the backend can acquire a session. Later changes to
the caller's object cannot alter current or concurrent reports.

After a successful backend run, the executor copies exactly the report view's
visible bytes and captures its trusted `repositoryRoot` before disposing the
session. The runner then applies its existing report-size validation and passes
the captured bytes and root to ingestion. An oversized report remains invalid,
and a disposal error still fails execution without ingestion.

Recording-backend tests cover the request boundary, invalid configuration,
concurrent use, sliced report views, cleanup mutation, and disposal failures.
This verifies the offline adapter contract only; it does not prove enforcement
by a production sandbox backend.
