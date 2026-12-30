# Restore timepoint precision

`normalizeRestoreDrillTimepoints` keeps RecoveryGuard measurements as integer
milliseconds. Before subtracting either timestamp pair, it checks that both
supplied instants can be represented exactly at millisecond precision. ISO
fractional seconds with more than three digits are supported when all digits
after the third are zero. A nonzero later digit makes only that measurement
unavailable; timestamps are not rounded, and timestamps from other drills are
never substituted.

RTO uses `serviceRestoredAt - startedAt`. RPO uses
`recoveryReferenceAt - latestRecoveredDataAt`. Each comparison is independent,
including when timezone offsets describe equivalent instants. Missing values,
unsupported fractional precision, invalid parsed instants, unsafe results, and
reversed intervals are unavailable. Equality meets its objective. A valid
exceeded RTO or RPO can independently support evidence promotion only for a
completed matching drill with matching target, finding fingerprint and head,
and a verified isolation attestation bound to that same drill context.

## Supported inputs and limits

The existing timestamp schema accepts ISO date-time values with an explicit
`Z` or numeric UTC offset. Millisecond precision accepts whole seconds, one to
three fractional digits, and additional trailing zeroes. Inputs with finer
nonzero fractional precision are retained as observations but cannot produce a
measurement. This preserves the integer-millisecond contract without relying
on `Date.parse` truncation.

The normalizer does not execute drills, set objectives, authenticate timestamp
provenance, or verify isolation beyond checking the supplied attestation and
its bindings. The caller remains responsible for the truth and authorization
of observations. Unsupported precision is unavailable evidence; it is not
rounded or inferred. Existing RecoveryGuard projection rules still determine
the final evidence level and CI availability.
