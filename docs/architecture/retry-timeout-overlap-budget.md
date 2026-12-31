# Retry timeout overlap budget

`assessRetryTimeoutOverlapBudget` estimates simultaneous outstanding work from
caller-normalized attempt start times and work lifetimes. It models the case
where a caller timeout does not stop the underlying operation. It does not
schedule or execute retries.

## Inputs and evaluation

Each of at most 1,000 attempts has a unique normalized `attemptId`, a
non-negative safe integer `startMs`, and a source reference bound by the caller
to the reviewed snapshot. `workLifetimeMs` is a non-negative safe integer when
known. Its omission means the lifetime is unknown. A confirmed cancellation
provides `cancellation: { status: 'confirmed', atMs }` and bounds the interval
even when lifetime evidence is absent. When both lifetime and cancellation are
provided, the earlier end applies. Cancellation cannot precede the start.

Finite work occupies `[startMs, startMs + workLifetimeMs)`. Thus work ending at
the same timestamp another attempt starts is not simultaneous. A zero lifetime
occupies no interval. The validator sweeps sorted event times, with ends applied
before starts, and reports the peak count and its interval. The first interval
whose count is greater than the positive declared `concurrencyLimit` is
reported with sorted attempt IDs and their corresponding source references.
Ties and output attribution are deterministic regardless of input order.

If any attempt has neither a bounded lifetime nor confirmed cancellation, its
ID appears in `unknownAttemptIds`. The peak and exceeded interval describe the
known finite intervals only; they are a lower bound and cannot establish that
the actual workload stays within the limit. A known interval that exceeds the
limit is still reported as `exceeds-limit`, even when other lifetimes are
unknown. Otherwise, any unknown lifetime makes the overall status `unknown`.
Safe integer overflow, malformed values, duplicate IDs and excessive input are
rejected as `invalid normalized input`.

## Limits

This is versioned `static_tool` evidence based only on caller-provided values.
It does not infer provider defaults, runtime retry behavior, cancellation from a
caller timeout, or actual resource use. The caller must bind attempt IDs,
lifetimes, cancellation confirmations and source locations to the reviewed
snapshot. It makes no external calls and is not exported from a package barrel.
