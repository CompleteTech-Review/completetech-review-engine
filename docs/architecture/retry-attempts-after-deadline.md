# Retry attempts after a deadline

`findRetryAttemptsAfterDeadline` checks caller-normalized retry schedules offline.
Each attempt has a minimum work duration, each intervening retry has a mandatory
minimum delay, and all values use milliseconds. The start of attempt one is zero;
the next start is the prior start plus the prior attempt's minimum work and the
intervening minimum delay. A start equal to the deadline is reachable. The result
reports the first start strictly after the deadline and the number of attempts in
that unreachable suffix.

The input contains exactly one delay bound between adjacent attempts. The final
attempt has no following delay. Optional maximum delay bounds are retained as
caller evidence but do not affect this earliest-start calculation. Missing
minimums or source evidence, inconsistent counts, and unsafe arithmetic produce
`unknown`. Invalid normalized shapes and durations are rejected. Inputs and
outputs are bounded, and findings are sorted by operation ID.

An optional caller-confirmed successful attempt truncates the schedule at that
attempt. This is supplied outcome evidence; the helper does not run attempts or
predict success. Without it, findings are conditional on every earlier attempt
failing. A schedule with no unreachable start can still have a worst-case total
that exceeds the deadline; use `retry-time-envelope.ts` for that separate
question. The helper does not infer default durations, jitter bounds, or runtime
timing.

`compareRetryAttemptsAfterDeadline` compares explicitly retained operation IDs
and lists newly unreachable attempt numbers. Unknown policy evidence remains
unknown, and an operation absent from the post-change findings has no new
unreachable attempts. The output is versioned `static_tool` evidence. Callers
remain responsible for binding normalized policies and sources to reviewed
snapshots. This helper does not change shared exports, runtime wiring, or evidence
ceilings.
