# Unused slots on the last page of a query

`compareLoopQueryPageTailWaste` is an internal, offline helper in
`@ctr/evidence`. It compares fixed-size reads at the same query site across
two revisions. A change can leave more slots unused even when the number of
requests stays the same.

For example, suppose each of three invocations needs 11 items. Both page
limits below require two requests per invocation.

| Page limit | Requests | Useful items | Requested capacity | Unused slots |
| ---------: | -------: | -----------: | -----------------: | -----------: |
|          6 |        6 |           33 |                 36 |            3 |
|         10 |        6 |           33 |                 60 |           27 |

The increase is 24 slots. Each invocation starts a fresh page sequence.
Combining all 33 items before rounding would hide part of the increase.

## Inputs and matching

The caller supplies `before` and `after` snapshots, each with a boolean
`complete` and up to 10,000 sites. Stable `functionIdentity` and `siteIdentity`
values bind the site across file moves, line changes and function renames.
Results use the current `functionName`, both source locations and deterministic
ordering by the length-prefixed function and site key.

Identities and names must be nonempty, trimmed and free of ASCII control
characters, with a maximum length of 512. Each `file` is a relative path of
at most 1,024 characters with no empty, dot or parent segments. Each `line`
is a positive safe integer. Invalid fields, duplicate keys and conflicting
names for the same function within a snapshot are rejected.

Only retained sites with `pagination` set to `fixed` on both sides qualify.
Added sites, removed sites and `unbounded` streams are excluded. The caller
supplies the same useful `itemCount` for each invocation within a revision,
a fixed `pageLimit` and an `invocationCount`. Counts must be nonnegative safe
integers and the limit must be a positive safe integer.

## Calculation and outcomes

Each invocation requests `ceil(itemCount / pageLimit)` pages. The last page
leaves `pages * pageLimit - itemCount` slots unused. Exact multiples leave
zero unused slots. Zero items require zero pages. Multiplying by the invocation
count gives the total requests, useful items, requested capacity and unused
slots. Zero invocations make every total zero. The helper uses integer
arithmetic with `BigInt` and returns aggregate counts and the increase as
decimal strings so even products above `Number.MAX_SAFE_INTEGER` stay exact.

- An incomplete snapshot makes the result inconclusive with no comparisons.
- A missing or null count or limit, a changed item count or a changed invocation
  count makes the site and overall result inconclusive. Other resolved sites
  remain available.
- Comparable sites include both sets of totals. Only a strict increase in
  unused slots for equal positive demand and equal positive invocation counts
  produces `page-tail-waste-increased`. Smaller pages that improve fit produce
  no finding, even if they require more requests.

## Evidence limits

All results are `model_inferred`. The caller establishes identity, completeness,
workload relevance and full-page request semantics. Variable limits, uneven
demand across invocations and extra probes for an empty page fall outside this
model. The helper does not inspect code, execute queries or tools, measure
bytes transferred, predict latency or make blocking decisions. It provides
no evidence that tests, drills or load tests ran.
