# RaceWatch worker evidence handoff

`assessRecordedRaceWatchFinding` is an offline worker boundary for recorded
specialist output. It parses the output with `RaceWatchFindingSchema`, which
requires an open RaceWatch finding at `model_inferred`. The caller supplies the
reviewed head, the independently computed finding fingerprint, the finding scope,
and an authorized observation snapshot. Output from another head is rejected.

The worker binds the normalized finding to the trusted head and fingerprint, then
passes those same values and the caller's snapshot to `assessRaceWatchEvidence`.
The returned finding retains `model_inferred`; the separate assessment carries
the evidence level, card and summary. A complete snapshot promotes only when a
supporting observation matches the trusted fingerprint and scope. Incomplete
inventory stays unknown, and unrelated observations do not promote.

A missing snapshot is invalid. An empty complete snapshot says that no RaceWatch
observations are available; it does not say a detector or test ran. Missing or
empty observations therefore never establish execution. Model supplied elevated
evidence is rejected by the RaceWatch schema. This boundary does not version a
manifest, call a provider, execute a scanner or integrate a live UI. The caller
remains responsible for authenticating and authorizing the head, fingerprint,
scope and snapshot.
