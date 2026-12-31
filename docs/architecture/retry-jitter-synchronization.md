# Retry jitter synchronization

`compareRetryJitterSynchronization` checks whether a policy edit forces two
callers to retry together. For example, attempt 2 of one operation could start
at 5–9 ms and attempt 3 of another at 6–10 ms. If both now start at exactly
8 ms, the result includes that pair and both retry locations in each revision.

## Comparable retries

The caller supplies complete `before` and `after` snapshots for distinct
revisions of one repository. Each operation declares a `groupId` and a
`startId` identifying the shared start within that group. Both must match
across callers and revisions. The caller binds these identities, operation
IDs, eligibility, bounds and source coordinates to the reviewed snapshots.
An incomplete snapshot makes the comparison `inconclusive` and suppresses
all pairs. Zero counts in that case convey no timing information.

`maxAttempts` counts the initial execution as attempt 1. The caller lists
only eligible retries, omitting cancelled attempts and preserving original
attempt numbers. The helper matches retries by group, start, operation and
attempt across revisions. A ceiling change leaves shared attempts comparable.
Added or removed retries have no pair of observations to compare.

Each retry supplies inclusive `earliestOffsetMs` and `latestOffsetMs` measured
from the shared start. Zero is valid. The helper assumes callers can choose
times independently within these bounds. It neither sums delays nor infers
correlations between callers.

## Pair comparison

Within each group and start, each unordered pair of retries from distinct
operations is compared once, including pairs with different attempt numbers.

- Disjoint windows always allow separate starts.
- Intersecting windows with at least one nonzero width allow separate starts
  even if the intersection is a single point. The helper counts these pairs
  in the edited schedule under `possibleOverlapCount`.
- Equal singleton windows force a simultaneous start. The helper reports
  the pair in `newlyForced` only if the earlier windows allowed separation.
  An already forced pair moving together to a new offset stays suppressed.

The helper visits groups, starts and operations in case-sensitive identifier
order and attempts in numeric order. Each retry is compared with earlier
operations in that order. It retains the first 1,000 witnesses and sets
`truncated` if there are more. Both `newlyForcedCount` and
`possibleOverlapCount` cover all comparable pairs.

## Limits

Each snapshot allows up to 1,000 operations and 1,000 retries in total.
Operation IDs must be unique within a group and start. Retry numbers must
be unique within an operation and fall between 2 and its ceiling. Offsets
are nonnegative safe integers, with the earliest no later than the latest.
Ceilings, attempt numbers and source lines are positive safe integers.
Identifiers are bounded to 128 characters. Each retry source must match the
snapshot repository and revision and use a relative path of at most 512
characters. Invalid input raises `invalid normalized input` without raw values.

This internal, offline helper produces versioned `static_tool` evidence.
It does not authenticate source extraction, execute retries, estimate live
traffic or recommend a policy. The package entry point, sandbox, manifest
and UI are unchanged.
