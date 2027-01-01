# Offline per PR finding precision and recall by preset

`presetPrFindingRatesReport` in
`packages/evaluation/src/preset-pr-finding-rates.ts` reports finding precision and
recall for each mapped pull request within a corpus and versioned agent, preset,
and model group. It is a private source helper and is not added to the package's
public exports. Inputs are recorded receipts with independently trusted
configurations plus caller-trusted, same-tenant case-to-PR mappings. It performs
no network or storage access.

For each `(run, repository, pull request number)` row, the report sums true
positives, false positives, and false negatives across mapped cases, then
calculates `TP / (TP + FP)` and `TP / (TP + FN)`. It also sums blocking true and
false positives and calculates blocking precision by dividing blocking true
positives by the sum of blocking true and false positives. A zero denominator
yields `null` for the corresponding ratio. Different repositories and different
runs remain separate PR identities. Exact receipt replays count once. Failed and
other incomplete runs are listed by the inherited grouped receipt report and do
not enter the finding totals.

Unmapped completed cases have their own case, TP/FP/FN, and blocking TP/FP totals
under `unmapped`, so partial mapping coverage is visible. Their blocking precision
is calculated from the pooled blocking counts with `null` for no blocking
predictions. Mapped PR plus unmapped blocking counts reconcile with the inherited
`groupedReceiptReport` blocking totals. A PR row describes only cases mapped to
that PR; the unmapped bucket does not receive a fabricated PR identity.

These per-PR ratios differ from `groupedReceiptReport`'s pooled group scores.
Pooled precision and recall sum counts across the full group before dividing;
per-PR rows sum counts only within each PR and retain separate ratios. Averaging
the PR ratios does not reproduce pooled group scores, especially when PRs have
different numbers of findings. Blocking precision follows the same pooled count
calculation at the PR and unmapped bucket level. The inherited clean case and
false block counts and false block rate keep their existing definitions.

Validation and exact replay handling come from `groupedReceiptReport`. Mapping
rows must identify completed cases, have a nonblank repository, a positive safe
PR number, and a preset matching the trusted configuration. The caller remains
responsible for authenticity and tenant isolation; the report validates
consistency but does not authenticate mappings or prove provider execution.
No thresholds, release gates, or public exports are changed.
