# ThreatSentinel interrupted evidence storage

`runThreatPack` treats each scanner report as an independent runtime ingestion. If
cancellation arrives after an object upload, the artifact can have an immutable
ciphertext object and pending metadata, but it is not downloadable. If cancellation
arrives after metadata finalization, the artifact is already ready and remains
downloadable even though the pack call reports partial work. In either case the
cancelled first scanner prevents the sibling scanner from starting.

Calling the pack again with the same bindings, report inputs and pins resumes through
the evidence runtime. A pending upload is validated and finalized without replacing
its existing object; a ready artifact is returned from its committed receipt. The
remaining scanner then runs and can commit its own artifact. A changed pin changes
the normalized evidence identity and fails ingestion against the committed receipt;
it cannot replace the existing ciphertext. Both recovered artifacts retain their
selected fork configuration and exact tool pins, and their normalized evidence stays
at `static_tool`.

Recovery is caller initiated. The runtime does not schedule retries, and cancellation
cannot roll back a completed metadata commit. An interrupted executor may have
performed work before cancellation, so callers must decide when replay is appropriate
and reuse the same admitted bindings and configuration inputs. These unit tests use
synthetic SARIF and inert executors with local storage ports; they do not establish
cross-process durability or live object-store and metadata behavior.
