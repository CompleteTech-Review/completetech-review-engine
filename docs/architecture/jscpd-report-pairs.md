# Offline jscpd report pair adapter

`correlateJscpdReportPairs` accepts an already decoded object with a `duplicates`
array. Each item must have `firstFile` and `secondFile` objects, each with a `name`,
positive safe integer `start` and inclusive `end` line. File names are interpreted
against the trusted absolute POSIX checkout root supplied separately. Names inside
the root become repository relative paths; names outside it, traversals and unsafe
paths are rejected. This intentionally supports only this report shape and does not
parse report text or invoke jscpd.

The duplicate list is capped at 2,000 entries and must be dense. Every row and both
locations are validated before the adapter builds pairs for `correlateCloneBlocks`.
The adapter forwards the caller's changed files, trusted tool provenance and origin;
the existing correlator remains responsible for changed-line overlap, pair ordering,
deduplication and evidence levels. Only the path and inclusive line coordinates are
projected. Fragments and arbitrary report fields, including raw report text, do not
reach the result.

The checkout root, changed-file diff, tool identity/version/tier and origin must be
bound by the trusted caller to the same review context. The adapter does not establish
those claims, run the tool, select a tool version, or verify report completeness. An
empty result therefore says only that no supplied pair overlapped the supplied changed
lines. `executed` origin permits the correlator's static-tool ceiling; other accepted
origins remain model-inferred. This offline adapter is not connected to a runner or
live ingestion path.
