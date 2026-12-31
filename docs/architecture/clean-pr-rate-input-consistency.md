# Consistent inputs for clean PR false-block rates

A PR with one false-blocked clean case and one seeded case is mixed. It must
stay out of the clean PR denominator. Previously, a second traversal of the
evaluations could replace the seeded case with a clean one after
`groupedReceiptReport` validated the mixed pair. That made the same report show
one clean case and a false-block rate of 100% for a PR that should be excluded.

## One snapshot per report

`cleanPrBlockingRatesReport` follows the
[mapped inline comments approach](inline-report-input-consistency.md). It reads
`evaluations` and `mappings` once from own enumerable data properties of a
non-array object. Both arrays must be dense, with own enumerable data entries
and no extra named or symbol keys. The report rejects proxies, accessor fields
and custom own iterators without invoking them.

The report accepts up to 10,000 evaluations and 320,000 mappings, allowing 32
cases per receipt. It checks each entry with `evaluationDocumentDigest` before
copying it with `structuredClone`. The store's document limits apply separately
to each entry, so a valid batch can exceed the size of one document.

Only these copies feed receipt validation, grouping, case flags and PR identity.
Exact replays count once. Within each run, the report groups cases by trimmed,
lowercase repository name and PR number. The same PR in another run counts
again. A clean PR contributes at most one false block. Incomplete mapping
coverage or no clean PRs yields `null` (`not_measured`). Complete coverage with
clean PRs and no false blocks yields `0` (`measured`).

## Limits

This [offline report](../evaluation/clean-pr-blocking-rates.md) relies on callers
to supply authentic receipts, configurations and mappings from one tenant.
The synthetic regression tests establish input consistency only. They cannot
establish live per-discipline M1 rates or a §18A baseline. Scoring, persistence
and publication are unchanged.
