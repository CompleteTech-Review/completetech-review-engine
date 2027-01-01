# Borg prune schedule fit

`reviewBorgPruneScheduleFit` is an internal offline RecoveryGuard estimate of whether
caller-normalized planned archive creations can populate an explicit number of daily
retention buckets in an inclusive observation window.

## Input and counting

The input provides an inclusive `startDay` and `endDay`, a required daily bucket
count, and one or more independent archive groups. Each group supplies its configured
`dailyKeepCount` and explicit planned instants. Every instant includes an ISO-8601
instant, the local calendar day resolved by the caller, and a source file and line.
The caller is responsible for the timezone resolution and for binding these values to
the declaration under review.

For each group, the assessment counts distinct supplied local days that fall inside
the window. Multiple planned creations on one local day count once. `missingDays`
lists window days with no planned creation. `attainableDailyBuckets` is the lesser of
the distinct scheduled-day count and `dailyKeepCount`. Schedule capacity and keep
capacity are reported separately as `scheduleStatus` and `keepCountStatus`; overall
`status` is sufficient only when both can meet the supplied objective. Groups are
never combined to satisfy each other's objective.

Inputs are bounded to 500 groups, 10,000 total planned instants and sources, a 3,660
day window, and 3,660 required or configured daily buckets. Invalid dates, duplicate
group IDs, sparse arrays, malformed instants, and invalid source locations are
rejected. Output groups, missing days, and source references are deterministic.

## Evidence level and limits

Every report and group assessment carries `evidenceLevel: 'model_inferred'`. The
estimate evaluates only the declared normalized schedule. It does not parse cron,
execute Borg or a schedule, inspect actual archives, establish archive creation,
verify pruning, inspect archive contents, or demonstrate successful restores. No
package export, external tool integration, or publication behavior is added.
