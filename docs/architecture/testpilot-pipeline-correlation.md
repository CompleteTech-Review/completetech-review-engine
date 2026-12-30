# TestPilot and PipelineGuard correlation identifiers

Issue #603 and issue #830. TestPilot finding IDs, evidence IDs and non-null matched
finding IDs, plus PipelineGuard finding and evidence fingerprints, must contain at
least one non-whitespace character according to JavaScript's whitespace definition.
Existing length bounds remain in force. TestPilot's `null` matched finding ID still
means unmatched evidence.

These identifiers are opaque. Validation preserves the supplied string: it does not
trim, change case or normalize values, and correlations use exact string equality.
Identical padded values correlate; values with distinct padding do not. A matching
failed TestPilot test or runtime record can promote evidence under its existing
rules, while matched context evidence remains contextual. PipelineGuard promotes
only a reproduced matching test or runtime observation. An incomplete PipelineGuard
snapshot remains unknown and cannot promote a finding.

These are offline projections over snapshots supplied by trusted callers. They do
not grant producer authority, authenticate or upload evidence, establish matching
correlations, or run customer CI or deployment smoke tests. Live integration,
head-bound ingestion and execution remain open with their respective maintainers.
