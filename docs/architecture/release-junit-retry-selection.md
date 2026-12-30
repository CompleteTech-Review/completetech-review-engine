# ReleaseGuard JUnit retry selection

`evaluateReleaseJunitRetries` is an internal, offline adapter around
`evaluateReleaseGuardCi`. A trusted caller supplies one installation, repository,
head and upgrade path, a complete attempt inventory flag, normalized reports with
independent numeric attempt order and report identity, and the expected report
identities for each attempt. The caller remains responsible for authorization,
head freshness, provenance and the truth of that inventory.

The adapter selects reports only from the highest supplied attempt order. It sends
that attempt to the existing evaluator only when its report identities match the
expected set exactly once. Missing or duplicate shards make the final attempt
incomplete; reports from earlier attempts are never used to fill it. A complete
empty inventory returns the evaluator's absent evidence messages. An incomplete
inventory or incomplete final attempt returns its unknown availability messages
and cannot promote findings.

Every report must match the supplied installation, repository, head and upgrade
path. Callers evaluate upgrade paths independently, so identical test names on
different upgrade paths cannot be combined. Within the selected attempt the
existing evaluator still requires exactly one matching failed test to promote a
finding, and preserves stronger existing evidence levels. Repeated test identities
across different report IDs remain ambiguous and do not promote.

This adapter does not ingest uploads or query live CI. It accepts normalized
reports and caller supplied inventory only; it does not authenticate them or
establish that an attempt order or expected report set is truthful.
