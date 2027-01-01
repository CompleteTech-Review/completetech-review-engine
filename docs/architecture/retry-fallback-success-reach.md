# Retry fallback success route reachability

`compareRetryFallbackSuccessReach` identifies designated terminal success
destinations that a reduced shared attempt allowance makes unaffordable. It
follows the conventions in
[retry-fallback-cycle-budget](retry-fallback-cycle-budget.md) and produces
versioned `static_tool` evidence without executing retries or estimating error
probabilities.

## Normalized graph and cost comparison

Each side (`before` and `after`) supplies a non-negative `attemptAllowance`,
unique `entryPoints`, unique `successDestinations`, and directed `edges`. Each
edge names `from`, `to`, and an optional positive integer `attemptCost`.

`evaluateRetryFallbackSuccessReachSide` computes the minimum cumulative cost
from any entry point to each designated success destination using Dijkstra's
algorithm over positive `BigInt` weights:

- Reaching a destination at `entryPoint === destination` costs `0`.
- Positive edge weights mean cycles never improve a minimum-cost route.
- Equal-cost ties break deterministically by lexicographic path order, so
  results are independent of input ordering across branches and shared suffixes.
- Exact fit (`minCost === attemptAllowance`) counts as `affordable` with
  `headroom: 0`.
- A higher minimum cost counts as `unaffordable` with a positive `shortfall`.
- An absent path counts as `no-path`, distinct from an unaffordable route.

## Diagnostics and inconclusive cases

`compareRetryFallbackSuccessReach` compares each destination in the sorted
union of both sides and emits deterministic diagnostics:

- `success-route-became-unaffordable`: affordable before, unaffordable after.
- `success-route-became-no-path`: reachable before (affordable or unaffordable),
  absent after.
- `inconclusive`: missing weight on an edge lying on a path from an entry point
  to that destination (`missing-weight`), minimum cumulative cost above
  `Number.MAX_SAFE_INTEGER` (`unsafe-arithmetic`), or a destination present on
  only one side (`missing-destination`).

Missing weights (`undefined` or `null`) on edges that cannot lie between an
entry point and a destination do not affect that destination. When the true
minimum cost is within the safe integer range, a more expensive overflowing
branch is ignored.

## Bounds and scope

Inputs allow at most 1,000 entry points, 1,000 success destinations, and 1,000
edges per side. Identifiers match `[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}`. Negative
or non-integer allowances, zero/negative/non-integer/unsafe edge weights,
duplicate identifiers, duplicate `(from, to)` edges, sparse arrays and
malformed records throw `invalid normalized input`.

This internal check produces versioned `static_tool` evidence only. It does not
extract policies, infer missing weights, execute retries, predict error
probabilities, or establish runtime behavior. Package exports, sandbox
integration, manifests and UI remain unchanged.
