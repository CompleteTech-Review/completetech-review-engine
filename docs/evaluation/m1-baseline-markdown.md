# M1 baseline Markdown report (offline)

`packages/evaluation/src/m1-baseline-markdown.ts` renders a reproducible local
Markdown baseline from trusted, single-tenant recorded evaluations by calling
`baselineCostEvidenceReport`.

It exports two functions:

- `renderM1BaselineMarkdown(input)` validates and aggregates a
  `BaselineCostEvidenceInput` through `baselineCostEvidenceReport`, then renders
  the resulting Markdown table.
- `formatM1BaselineMarkdown(report)` formats an already-computed
  `BaselineCostEvidenceReport` using only allowlisted aggregate fields, sorting
  groups and configuration digests in code-unit order and escaping every table
  cell with `sanitizePublishedText` from `@ctr/core`.

## Included fields

Each row shows:

- corpus digest
- versioned agent, preset, and model identities
- sorted configuration digests
- completed and incomplete run counts (with incomplete status counts, never run IDs)
- completed case count
- precision with numerator and denominator (`TP / (TP + FP)`), or `Undefined (0/0)`
  when the denominator is zero, or `Not available (no completed cases)` when no
  runs completed
- mapping coverage (`mappedCases/completedCases`) and spend coverage
  (`observedCases/completedCases`)
- actual cost per PR (average, median, p95, unique PRs, and run count in ledger
  micros), total actual micros, and cost status (`measured` or `not_measured`)

Observed zero spend is preserved as `0`. Partial mapping or missing observations
remain `Not measured` (`not_measured`) rather than being rendered as zero.
Time to first review stays `not_measured` in offline recorded evaluations.

## Excluded fields and safety

Only allowlisted aggregate fields are rendered. Raw findings, repository names,
review-run IDs, observation timestamps, committed/reserved amounts, and case IDs
are excluded. Every displayed text value passes through
`sanitizePublishedText(value, { singleLine: true })` and newline normalization so
HTML, links, mentions, line breaks, and Markdown table pipes cannot break table
structure or leak unsafe markup.

## Generating and reviewing locally

Build the package dependencies and run the targeted Vitest suite with one worker:

```sh
pnpm --filter @ctr/evaluation... build
pnpm --filter @ctr/evaluation test --maxWorkers=1 test/m1-baseline-markdown.test.ts
```

To generate a Markdown file from a local script or fixture containing trusted,
same-tenant recorded evaluations, pass your `BaselineCostEvidenceInput` to
`renderM1BaselineMarkdown(input)` and write the returned string to a local file
for inspection. Review the output to confirm that:

1. all expected corpus, agent, preset, model, and configuration digests appear;
2. incomplete or failed runs are separated from completed precision metrics;
3. mapping and spend coverage match completed cases before treating cost as
   `measured`;
4. zero spend is shown as `0` and missing observations as `Not measured`; and
5. no repository names, raw findings, or observation payloads appear.

## Out of scope

Publishing a baseline to the evals repository, choosing quality or cost
thresholds, and certifying the M1 exit gate remain outside this module and
require maintainer/owner review with suitable evidence.
