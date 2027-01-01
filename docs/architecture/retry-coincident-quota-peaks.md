# Retry coincident quota peaks

`assessRetryCoincidentQuotaPeaks` checks caller-normalized retry timestamps across
known schedules sharing a quota using a rolling window. Each quota declares an
explicit nonnegative safe-integer `limit`, a positive safe-integer
`windowDuration`, and its complete list of `scheduleIds`.

All retry events for a quota are sorted by timestamp, schedule ID, and source
coordinates so reordered inputs yield identical results. The sliding window is
half-open on the left and closed on the right:
`(windowEndInclusive - windowDuration, windowEndInclusive]`. An event whose
elapsed distance `windowEndInclusive - at` equals or exceeds `windowDuration`
is expired and excluded. All simultaneous attempts at `windowEndInclusive` are
counted together before comparing against `limit`.

For each quota, the earliest rolling window achieving the maximum attempt count
is returned as a deterministic `peakWitness` containing its endpoints, count,
and sorted events. Distinct schedules sharing the same source coordinate are
retained and counted separately. A peak above `limit` returns `exceeds` with the
`excess` count; otherwise it returns `fits`. Missing declared schedules,
missing timestamps, or missing source references return `unknown` with
`missing-evidence`. Quota membership mismatches return `unknown` with
`membership-mismatch`.

Inputs are bounded to 1,000 quotas, 1,000 schedules, 1,000 schedule IDs per
quota, and 1,000 total retry timestamps. Invalid or oversized inputs throw.
Results are versioned `static_tool` evidence (`1.0.0`). Original attempts and
token-bucket refill semantics are outside this check.
