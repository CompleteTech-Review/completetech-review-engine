# Retry-after tail feasibility

`assessRetryAfterTailFeasibility` composes `assessRetryAfterBudgets` with
`assessRetryTimeEnvelopes` over caller supplied normalized bounds. It checks the
required wait before the next retry, then checks each remaining schedule prefix
against the same request deadline. `retryDelayBoundsMs` contains only delays
after that next attempt, so the required wait is counted once.

## Outcomes

- `exhausted`: the declared attempt limit has already been reached.
- `next-attempt-exceeds`: the next retry cannot finish by the deadline.
- `later-shortfall`: the next retry fits, but a later prefix crosses the
  deadline. `firstCrossingAttempt` is the one-based attempt and
  `crossingPrefixMs` is its worst-case completion time from request start.
- `fits`: every declared attempt fits, including exact deadline equality.
- `unknown`: evidence is missing, the delay count disagrees with the attempt
  count, or safe integer arithmetic cannot represent a total.

Each check retains the budget assessment and source coordinates. This is
`static_tool` analysis of supplied bounds. It does not change retry policy,
execute requests, or establish runtime behavior. The versioned local fixture
scores seeded findings and clean cases by policy location and crossing attempt;
uncertainty is tracked separately. No external evaluation floor is claimed;
that remains open for the evaluation owner.
