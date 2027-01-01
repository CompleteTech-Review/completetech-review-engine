# Outline expectation conflict corpus

`outline-expectation-conflict-corpus-v1` is a versioned synthetic replay for
`analyzeGherkinConflictingExampleOutcomes` in `@ctr/evidence`. It evaluates the
existing offline helper on seeded contradictions and clean Scenario Outlines
without modifying production logic, parsing raw Gherkin, or executing scenarios.

## Coverage and labels

The corpus defines 7 authorized `project_requirement` targets across 6 outlines
(`inventoryComplete: true`):

- `acme/roadmap/REQ-101` (conflict): matching inputs across two `Examples`
  blocks with reordered headers (`features/pricing-reordered.feature`, row lines
  `22` and `32`).
- `acme/roadmap/REQ-102` (conflict): identical expected outputs repeated on row
  lines `22` and `24`, with a disagreeing expected output on row line `23`
  (`features/shipping-tiers.feature`). Agreeing rows must be grouped together in
  one variant.
- `acme/roadmap/REQ-103` (conflict): a malformed `ragged_row` at line `23`
  beside a valid conflict between row lines `22` and `24`
  (`features/tax-rates.feature`).
- `acme/roadmap/REQ-104` (clean): identical expected outputs repeated across
  reordered blocks (`features/clean-repeats.feature`).
- `acme/roadmap/REQ-105` and `acme/roadmap/REQ-106` (clean): different
  authorized targets sharing identical inputs in separate `Examples` blocks
  (`features/shared-inputs.feature`).
- `acme/roadmap/REQ-107` (clean): delimiter-containing cell values (`|` and
  `\u0000`) that must not collide (`features/delimiter-cells.feature`).

Each expected conflict label records the resolved requirement (`kind`,
`identifier`), outline (`path`, `outlineLine`, `scenario`), and exact groups of
agreeing row locations (`variants`).

## Local scoring

`packages/evidence/test/outline-expectation-conflict-corpus.test.ts` matches
actual and expected conflicts one to one using canonicalized `(kind, identifier,
path, outlineLine, scenario, sorted variants)` identities.

- Seeded replay: `3` true positives, `0` false positives, `0` false negatives
  - Precision: `3 / 3` (`1.00`, denominator `3`)
  - Recall: `3 / 3` (`1.00`, denominator `3`)
  - Clean targets (`REQ-104` through `REQ-107`) all remain `referenced` with
    `conflictCount: 0`.
  - Binding diagnostic reported: `ragged_row` (`1` diagnostic).
- Wrong-variant sensitivity check: moving row `24` from the agreeing variant
  `[22, 24]` into the dissenting variant `[23]` preserves the total conflict
  count (`3`) but drops scoring to `2` true positives, `1` false positive, and
  `1` false negative (`precision = 2 / 3`, `recall = 2 / 3`).
- Privacy check: every business cell value from the fixture is verified absent
  from the serialized helper output, and no execution-claim terms (`executed`,
  `passed`, `failed`, `verified`) appear.

## Command and limits

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/outline-expectation-conflict-corpus.test.ts --maxWorkers=1
```

These metrics describe only this fixed synthetic corpus. They do not establish
real-world accuracy, SpecTrace manifest quality floors, live agent behavior, or
release-gate readiness. Production logic, external repositories, quality floors,
and release gates remain unchanged.
