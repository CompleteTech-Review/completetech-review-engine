# Retry quota refill boundaries

`assessRetryQuotaRefillBoundaries` replays one caller-normalized quota bucket in
timestamp order. The input declares the starting balance, maximum balance,
chronologically ordered refill observations, and timestamped retry demands for
identified operations. Each observation and demand carries a source reference.
Times and amounts are nonnegative safe integers in one caller-selected unit.

At each timestamp, all demands are treated as one simultaneous batch. Their
amounts are summed before comparing with the available balance. If the batch is
too large, the result reports the first deficit time and amount and retains all
competing operation IDs and sources; it does not assign a losing caller. Refill
amounts are added in the supplied order and balance is capped at the declared
maximum after every refill, so capacity above the ceiling is discarded. When a
refill and demand share a timestamp, every refill at that timestamp must
explicitly say `before` or `after` the demand batch, and they must agree. Missing
ordering is ambiguous evidence and returns `unknown`.

Missing balances, amounts or source references return `unknown`. Unsafe
intermediate additions and unsafe simultaneous demand totals also return
`unknown`. Malformed inputs, duplicate operation IDs, unordered refill times,
invalid source coordinates and inputs above 1,000 observations or demands are
rejected. The result is versioned `static_tool` evidence. The caller must bind
the normalized records to one reviewed revision. This replay does not schedule
requests, modify breakers, infer provider quotas, or claim runtime behavior.
