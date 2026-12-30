# Preview k6 summary normalization

`normalizePreviewK6Summary` accepts the bounded k6 summary subset
`metrics[metric].thresholds[threshold].ok`, where `ok` must be a boolean. It
requires a customer preview identity, the independently reviewed head, a trusted
run completion value, and an explicit mapping from source metric and threshold
names to opaque scenario, metric and threshold identifiers. A missing preview
target, invalid summary shape, or mismatch with the reviewed head is rejected.

Mapped completed thresholds retain their explicit pass or fail outcome. A
trusted incomplete run produces `interrupted` results regardless of the summary
booleans. Missing and duplicate mappings produce `unmapped` and `ambiguous`
results, so neither can be mistaken for a pass. Output includes only scope,
opaque identifiers and status; raw metric and threshold names, endpoint and
workload fields are not copied.

This helper does not establish CI authenticity, execution verification, or a
finding association. It does not select thresholds, run k6, change the existing
ScaleArchitect assessor, or enable uploads. A caller must establish those trust
facts independently before passing evidence to an assessment path. The
synthetic tests establish only the local normalization behavior; customer CI
integration and live preview authorization remain open.
