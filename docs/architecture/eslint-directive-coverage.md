# Offline ESLint directive coverage

`compareEslintDirectiveCoverage` compares normalized ESLint observations supplied
by a trusted caller. Each observation contains only a repository path, rule ID,
caller-provided stable occurrence ID, and whether the diagnostic was visible or
suppressed. The helper does not accept or return source snippets or suppression
justifications.

Observations match only when path, rule ID, and occurrence ID all match. A visible
observation that becomes suppressed is `newlySuppressed`; an observation that
remains suppressed is `unchangedSuppressed`; an observation that disappears is
`absent`. A caller should assign occurrence IDs consistently across revisions.
Duplicate identities in either inventory are rejected as ambiguous. Results are
sorted by identity, so input ordering does not affect output.

Both snapshots must declare complete suppression inventories and carry the same
ESLint version, evidence tier, and trusted platform configuration reference.
Otherwise the comparison is unavailable. The platform reference and tool
provenance are caller attestations; this helper does not authenticate them,
discover directives, read repository configuration, or execute ESLint/plugins.
It also cannot establish that the caller's occurrence identities remain stable
for the same underlying diagnostic. Its classifications are advisory and remain
within the supplied evidence ceiling.
