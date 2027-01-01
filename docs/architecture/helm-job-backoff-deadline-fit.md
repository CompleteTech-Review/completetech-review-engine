# Helm Job retry starts and active deadlines

`compareHelmJobBackoffDeadlineFit` compares two caller-normalized Helm renders
offline. It checks whether the Job deadline leaves room to **start** every
allowed attempt at the supplied minimum timings.

## Inputs

Supply `before` and `after` with the same `chartName` and `renderContext`
identifiers. Each uses the [Job completion target inventory](helm-job-completion-targets.md)
format for completeness, templates, document indexes and `batch/v1` Job identities.
The caller must bind the configuration and timing evidence to the correct render.

Each Job needs effective `completions` and `parallelism` of one, Pod template
`restartPolicy` of `Never`, an explicit nonnegative `backoffLimit` and a positive
Job-level `activeDeadlineSeconds`. Omitted completion mode means `NonIndexed`.
Suspended Jobs, other modes, per-index fields, unsupported counts or restart
policies, missing values and unbounded deadlines (`null`) produce an `unknown`
assessment with a reason.

For a retry limit of `n`, supply two arrays of nonnegative whole seconds.

- `minimumAttemptSeconds` gives the duration of each of the first `n` attempts.
  An optional final duration is validated but cannot affect its own start.
- `minimumDelaySeconds` gives the `n` gaps between a failed attempt ending and
  the next attempt starting.

Zero retries allow one start, with two empty arrays sufficient. Missing or
mismatched arrays leave the assessment unknown. The helper assumes no controller
backoff schedule.

## Calculation and comparison

Attempt 1 starts at zero. Each next start adds the preceding duration and gap.
For example, durations `[3, 4]` and gaps `[2, 6]` yield starts at 0, 5 and 15
seconds. A deadline of 16 permits all three starts. With a deadline of 15 the
third attempt is unreachable because a start must precede the deadline strictly.
The helper adds with `BigInt` and returns the first unreachable attempt's
`earliestStartSeconds` as an exact decimal string.

Only retained Jobs with the same namespace and name are compared. Omitted
namespaces stay distinct from named ones. Observations carry both assessments
and both template paths and document indexes, sorted by namespace and name.
An unreachable attempt and all later allowed attempts form a contiguous range.
A finding reports the first attempt in the current range that was outside the
old range, including any newly allowed but unreachable retry. Unchanged
shortfalls and unknown comparisons yield no finding. Incomplete or failed
renders, or mismatched charts or contexts, produce a diagnostic alone.

## Limits

The inventory limits each render to 10,000 templates and 10,000 Jobs. The helper
allows at most 10,000 retries, 10,001 durations and 10,000 gaps per Job and
100,000 timing values in total per render. Unsafe or malformed numbers,
oversized inputs, invalid identities or paths and duplicate Jobs or document
locations throw `invalid normalized input`.

All evidence is capped at `static_tool`. A fit establishes only that the
supplied lower bounds permit the starts. The helper does not parse YAML,
execute Helm, contact a cluster, verify timings, or predict scheduling,
completion or failure.
