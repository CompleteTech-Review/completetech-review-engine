# Cross-report discipline clean-case denominators

`packages/evaluation/test/discipline-clean-denominators.test.ts` connects
`disciplinePresetRates` to `groupedReceiptReport` using the same offline,
synthetic recorded-reference fixtures.

## Partition assumption

Each corpus supplies an explicit, independently sourced case-to-discipline
assignment list where every case (including every clean case) belongs to
exactly one trusted discipline. `disciplineReceipts` (invoked by
`disciplinePresetRates`) enforces that assignments have unique case IDs and
that every completed receipt contains exactly one result for each assigned
case, with no missing or extra cases.

Because the trusted assignments partition each completed run's results without
overlap or omission, summing the per-discipline `cleanCases` denominators and
`falseBlocks` numerators within a `(corpus, agent, agentVersion, preset,
presetVersion, model, modelVersion)` group recovers the overall `cleanCases`
and `falseBlocks` counts reported by `groupedReceiptReport`. The test verifies
this against an independent counter computed directly from the deduplicated
completed receipts and trusted assignments.

## Null rates and incomplete runs

- When a discipline has `cleanCases === 0` (including the `db` discipline in the
  mixed corpus and every discipline in the seeded-only corpus),
  `falseBlockRate` is `null` rather than `0` or `NaN`.
- When an overall group has completed runs consisting solely of seeded cases,
  `groupedReceiptReport` returns non-null `metrics` with `cleanCases: 0`,
  `falseBlocks: 0`, and `falseBlockRate: null`; summing the discipline rows
  recovers `0` for both numerator and denominator.
- Failed, cancelled, timed-out, and incomplete runs stay in `incompleteRuns`
  outside measured totals in both reports. For an incomplete-only group,
  `groupedReceiptReport` returns `metrics: null` while `disciplinePresetRates`
  returns `disciplines: []`, and both list the same incomplete runs.

## Aggregate improvement masking a discipline regression

The fixture includes `simpson-agent` with unequal discipline clean-case
denominators (`api`: 4, `web`: 3, `security`: 1, `db`: 0 per run) across
different agent, preset, and model versions:

- `v1` (1 completed run): `api` 2/4 (`0.5`), `web` 1/3, `security` 0/1 (`0`),
  `db` 0/0 (`null`); aggregate `3/8` (`0.375`).
- `v2` (2 completed runs sharing timeout variants, plus 1 timed-out run):
  `api` 0/8 (`0`), `web` 1/6, `security` 2/2 (`1`), `db` 0/0 (`null`);
  aggregate `3/16` (`0.1875`).

The aggregate false-block rate improves from `0.375` to `0.1875`, while the
`security` discipline worsens from `0` to `1`. Reporting per discipline keeps
that worsening observable.

## Determinism, replays, and boundaries

The test varies replay counts (0, 1, and 2 exact replays, within a batch and
across batches) and verifies identical JSON output when batch order, run
order, assignment order, and per-receipt result order are reversed. Stripping
replayed receipts yields the same output. It also checks that non-blocking
advisory findings on clean cases do not increment `falseBlocks`, that duplicate
discipline assignments are rejected, and that conflicting receipts sharing a
`runId` throw in both reports.

## Scope and limits

These checks use synthetic recorded-reference fixtures offline. They do not
introduce release thresholds, new report APIs, or real provider data, and they
do not authenticate tenant isolation, assignment provenance, or live execution.
