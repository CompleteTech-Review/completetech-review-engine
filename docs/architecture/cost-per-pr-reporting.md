# Cost-per-PR reporting by preset

`buildCostPerPullRequestReport` turns review cost rows into weekly and per-preset
statistics for weekly digests and evaluation reports. The core module is
infrastructure-free: the caller joins ledger usage events to the review's repository, PR
number, preset and completion time.

## Input

Each row carries:

| Field               | Meaning                                                                            |
| ------------------- | ---------------------------------------------------------------------------------- |
| `reviewRunId`       | Optional run identity; duplicate IDs are rejected so a retry is not double-counted |
| `repository`        | Repository full name                                                               |
| `pullRequestNumber` | Positive GitHub PR number                                                          |
| `preset`            | Review preset that produced the run                                                |
| `completedAt`       | ISO timestamp with offset; the UTC instant determines the week                     |
| `committedMicros`   | Requested reservation cost for the run (default 0)                                 |
| `reservedMicros`    | Open reservation cost for the run (default 0)                                      |
| `actualMicros`      | Actual usage-event cost for the run                                                |

## Grouping

- Pull-request identity is a case-insensitive repository plus PR number. Multiple runs of
  one PR contribute all their spend to totals and the run count, but count as one pull
  request for average, median and p95.
- `byPreset` summarizes each preset with PR count, run count, committed/reserved/actual
  totals, average actual spend per PR, median actual spend per PR and nearest-rank p95.
- `weekly` groups by ISO-8601 UTC week (`YYYY-Www`) and preset, with unique PR count, run
  count, totals and average actual spend per PR.
- Duplicate `reviewRunId` values are rejected. Empty input produces empty tables, not a
  fabricated row.
- Results are sorted by preset and by week/preset, so weekly and evaluation reports are
  reproducible.

## Reporting and pricing

`renderCostPerPullRequestReport` produces a Markdown report with a per-preset table and a
weekly table. Amounts remain in ledger micros so the caller can apply the account
currency; 1,000,000 micros equals one currency unit. The per-preset average, median and
p95 are the inputs for comparing presets and pricing decisions.

The weekly table is the direct source for a weekly digest; the per-preset table is the
source for evaluation reports and pricing reviews. No database or network access is
performed here.
