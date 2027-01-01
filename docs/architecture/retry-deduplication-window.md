# Retry deduplication window

`assessRetryDeduplicationWindows` compares caller-normalized retry start offsets
with the guaranteed lifetime of a stable idempotency key for the matching
operation. The first attempt is at offset zero; each supplied range describes
one later retry in milliseconds. A single-attempt policy has an empty schedule.
The analyzer sorts ranges by their earliest possible start before identifying
the first definite crossing.

A guarantee must identify the same operation and key as the retry policy, use
matching repository and revision evidence, provide a nonnegative retention
window, and state whether the key remains guaranteed at the exact expiry
instant. With an inclusive boundary, a retry at exactly the retention duration
is protected. With an exclusive boundary, equality is unprotected.

A retry range is definitely unprotected when its earliest start is beyond the
guaranteed window under the declared boundary convention. A range whose earliest
start is protected but latest start is unprotected is listed as uncertain
jitter. The result reports the first definite crossing independently from
uncertain ranges. Missing or mismatched evidence yields `unknown`; a crossing
reports only a schedule risk and does not claim that a side effect occurred.

Results use version `1.0.0` and `static_tool` evidence. Inputs are limited to
1,000 policies, guarantees and retry ranges per policy. The caller must bind
normalized operations, keys, schedules, guarantees and source references to the
reviewed snapshot. This module does not call services or alter runtime retry
behavior.
