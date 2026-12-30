# Offline pooled discipline false-block rates by preset group

`disciplinePresetRates` in `packages/evaluation/src/discipline-preset-rates.ts`
is a private offline reporting helper (not exported from
`packages/evaluation/src/index.ts`). It builds on `disciplineReceipts` to pool
clean-case counts and false blocks by discipline within each versioned
`(agent, agentVersion, preset, presetVersion, model, modelVersion)` group.

## Behavior

- Calls `disciplineReceipts` on each supplied corpus batch to reuse its input
  validation, corpus digest check, `groupedReceiptReport` receipt validation,
  and replay deduplication.
- Checks for conflicting run identities across batches as well as within a
  batch; exact replays count once and conflicting records throw.
- Establishes one canonical case-to-discipline inventory for each full corpus
  identity (`id`, `revision`, `digest`) across all batches. Assignment order is
  ignored; changed membership or labels throw, including when a batch contains
  only incomplete receipts. Distinct corpus revisions retain independent
  inventories.
- Keeps distinct corpus identities (`id`, `revision`, `digest`) separate even
  when configuration labels match.
- Keeps different `agentVersion`, `presetVersion`, or `modelVersion` values
  separate even when they share a preset name.
- Pools `cleanCases` and `falseBlocks` across all completed runs in each
  `(corpus, group, discipline)` bucket before dividing. It never averages
  per-run rates.
- Reports `falseBlockRate: null` when a discipline has zero clean cases.
- Counts only blocking clean-case results (`falseBlock: true`); non-blocking
  advisory findings on clean cases do not increment `falseBlocks`.
- Preserves failed, cancelled, timed-out, and incomplete runs in
  `incompleteRuns` outside `completedRuns`, `completedRunIds`, and measured
  discipline totals.
- Sorts groups, disciplines, configuration digests, completed run IDs, and
  incomplete runs deterministically so swapped input order yields the same
  report.

## Trust assumptions

- The caller supplies records from a single trusted tenant, an independently
  sourced corpus identity (`id`, `revision`, `digest`), and its complete
  case-to-discipline assignment list. Across batches, the helper treats that
  full corpus identity as the trust boundary and rejects any different
  canonical assignment inventory for it.
- Like `disciplineReceipts`, this helper validates consistency among the
  supplied records; it does not authenticate the corpus, assignments, receipt
  writer, or provider execution claims.
- It performs no network, storage, provider, or agent calls, sets no quality
  targets or merge gates, and makes no claims about measured M1 quality.
- Tests use synthetic recorded receipts only.
