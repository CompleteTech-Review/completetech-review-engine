# Inline comment volume distribution

`inlineVolumeDistributionReport` in
`packages/evaluation/src/inline-volume-distribution.ts` extends the mapped inline
comment report with the frequency of per-PR comment totals. A review row is one
evaluation run and one normalized repository/PR pair. All completed cases mapped
to that pair in that run contribute to its total, so a PR with several cases is
counted once. Repository names are trimmed and lowercased for identity. The
frequency table includes zero-comment reviews; the maximum lists each matching
review identity, including its evaluation run ID.

Groups retain the existing corpus digest and exact agent, preset and model version
identity. Exact repeated receipts count once, as in `groupedReceiptReport`.
Cancelled, failed, timed out and otherwise incomplete runs do not contribute to
completed case totals or distributions. Completed cases must all have a valid
mapping for a group's statistics to be measured. When coverage is incomplete,
`inlineVolumeDistribution` is null and its status is `not_measured`; mapped totals
are not presented as a full distribution. `totalInlineComments` still reconciles
with the existing mapped report, and a complete distribution's frequency counts
sum to its distinct per-run PR denominator.

The report accepts the existing grouped receipt inputs (at most 10,000 receipt
rows, with at most 32 case results per receipt), and caller-supplied case-to-PR
mappings validated by `mappedInlineCommentsReport`. It performs no I/O and
publishes no comments. The caller must obtain trusted receipts and configurations,
isolate a single tenant, and establish the authenticity and correctness of the
mappings. Receipt digests establish internal consistency, not who created a
receipt or whether a live agent produced it. These synthetic offline tests do not
prove live GitHub mapping accuracy, repository case-folding equivalence, provider
behavior, or production review quality. No policy threshold is defined.
