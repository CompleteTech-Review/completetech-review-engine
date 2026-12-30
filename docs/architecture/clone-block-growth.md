# Offline clone block growth comparison

`compareCloneBlockGrowth` compares caller-normalized jscpd pair snapshots. Each
pair needs a unique, stable `occurrenceId` supplied by a trusted cross-revision
mapper. IDs, rather than array positions or file pairs, distinguish clones,
including multiple pairs between the same files. Endpoints are canonicalized by
repository-relative path and inclusive coordinates, so reversed pairs compare
identically. Both endpoints in each pair must measure the same number of lines;
inconsistent detector measurements are rejected.

Only IDs present in both complete snapshots are observations. A pair present in
only one revision is omitted, leaving first appearances and removals to another
comparator. Growth and shrinkage use the inclusive endpoint span lengths. Start
line movement by itself does not affect the result, so insertion above a clone
does not look like growth. Each observation includes both endpoint lengths and
the head-side changed-file attribution supplied with that occurrence.

Both snapshots must name jscpd and provide the same non-empty tool version and
settings fingerprint. A mismatch or unavailable coverage makes the comparison
incomparable and returns no observations. Inputs are capped at 2,000 occurrences
per revision. No source text is accepted or returned, and this helper never
executes jscpd.

The comparator does not authenticate occurrence IDs, detector settings, changed
files or snapshot completeness. The caller must bind them to the intended
revisions and pinned detector run. In particular, an incorrect cross-revision
mapping can compare unrelated clones. The helper is internal evidence and does
not connect to CleanCode execution or ingestion. Tool sandboxing, runner
integration and owner decisions about production configuration remain open.
