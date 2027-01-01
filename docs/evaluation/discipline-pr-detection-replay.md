# Offline discipline and PR finding replay

`disciplinePrDetectionReplay` in
`packages/evaluation/src/discipline-pr-detection-replay.ts` reconciles the
existing pooled discipline precision and recall report with recorded
case-to-PR mappings. It joins by evaluation run and case, then reports
completed case counts and true positives, false positives, and false negatives
for each discipline, mapped PR, and unmapped bucket. PR identity includes the
run and normalized repository, so equal PR numbers in separate repositories
remain separate.

The report retains corpus identity and the complete agent, preset, and model
version group. It uses the existing `disciplineReceipts` validation and
`disciplineCorpusMetrics` scoring via `disciplinePresetDetection`; precision
and recall use pooled counts and return `null` for zero denominators. Incomplete
runs remain listed but do not contribute to completed counts. Conflicting
assignments for one corpus identity and invalid or repeated mappings are
rejected. Deterministic ordering makes shuffled input produce the same report.

This helper is internal and offline. It consumes caller supplied recorded
receipts, trusted assignments, and PR mappings; it does not authenticate those
records, access GitHub, call agents or providers, or publish a baseline. The
tests use synthetic recorded receipts only. Connecting an authorized source of
production records and deciding whether to publish a baseline remain open for
the evaluation maintainers.
