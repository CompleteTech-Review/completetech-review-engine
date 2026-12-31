# Offline grouped receipt report

`groupedReceiptReport` in `packages/evaluation/src/grouped-receipt-report.ts` accepts
an array of `{ receipt, configuration }` pairs. Obtain each terminal receipt through
the evaluation store and supply its independently trusted recorded-reference
configuration. All inputs must belong to the same trusted tenant: receipts do not
contain tenant IDs. The caller is responsible for tenant isolation and for the
authenticity of both records. The report performs no database or network access.
The source module is the entry point; it is not exported from the package root.

The report checks the configuration digest against both copies, requires bounded
string versioned references (matching the recorded-reference validator's string
type check so numbers, booleans, and single-element arrays are rejected while
numeric-looking strings remain valid) and recorded-reference runtime provenance.
Before sorting, grouping, or deduplicating rows, it validates every retained case
against the evaluation store contract: case ID and digest formats, status-specific
result digest, exact fields, bounded nonnegative counts, clean and false-block
labels, count relationships, and zero metrics, usage, and timing for `not_run`.
It then verifies the evidence digest and completed metrics against retained case results. It refuses
conflicting records for a run and counts an exact replay once. Hashes detect
inconsistencies; they do not authenticate a writer or establish that an agent or
provider executed. The store binds results to corpus provenance when finalizing;
the receipt alone does not contain that provenance, so this report relies on a
trusted store receipt for that binding.

Groups are keyed by corpus digest and agent, preset and model names and versions.
Configuration digests are listed for each group, including when other configuration
settings differ. The configuration shown is the one bound to the smallest sorted configuration digest;
its timeout settings do not describe all runs in a group. Completed counts are
pooled before calculating precision, recall, blocking precision and clean-case
false-block rate. Inline comments are divided by completed cases (synthetic PRs).
Ratios with zero denominators are null. Incomplete runs are listed separately and
never enter completed metrics; a group with no completed cases has null metrics.
Valid cancelled and timed out receipts may retain `not_run` rows with null result
digests and zero usage; those cases remain available as incomplete-run evidence.

Time to first review and cost per PR are null with `not_measured` status: stage
elapsed time and token counts are not authoritative wall-clock review or monetary
measurements. The existing mock harness already provides single-run quality scores,
replay and unavailable time/cost markers; this report adds grouped offline evidence.
It does not activate providers, establish a release benchmark, or implement a
production dashboard or regression gate.
