# Offline Vale JSON observation adapter

`projectValeJsonObservations` accepts decoded Vale JSON as a bounded map from
canonical repository paths to alert arrays. Each alert must provide a valid
`Check`, `Severity`, and positive integer `Line`. The adapter discards every
other field, including Vale messages, excerpts, and replacement actions, then
passes normalized observations to `projectValeProseEvidence`.

Execution metadata, file statuses, and changed line ranges are separate inputs.
Every `reviewed` file must have a map entry, including files with no alerts;
`skipped` and `failed` files remain visible through the projector and cannot
have alert entries. Unknown paths, missing coverage, malformed alerts, sparse
arrays, and more than 2,000 observations are rejected. An empty Vale map does
not create execution metadata or imply successful execution.

Accepted findings retain the projector's exact static evidence attribution
(`static_tool`, tier 0) and its changed-line mapping. This adapter invokes no
tool, reads no files, and is not exported from the package entrypoint. Callers
remain responsible for authenticating execution and binding the supplied
inventory and ranges to the same reviewed snapshot.
