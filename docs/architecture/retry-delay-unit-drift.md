# Retry delay unit drift comparison

`compareRetryDelayUnitDrift` compares caller-normalized retry schedules across a
base and reviewed revision when the declared duration unit changes. It matches
policies by stable `identity` and schedule entries by 1-based retry `position`,
reporting changed effective waits attributable to an unchanged numeric literal
reinterpreted under a different duration unit.

Each finding is emitted as `static_tool` evidence with `unit-drift-delay-change`,
including both source locations, both declared units, raw and effective delays in
milliseconds, and any supplied caps in milliseconds. Step source coordinates take
precedence over policy source coordinates when provided.

## Supported subset

- Explicit duration units: `seconds` (alias `s`) and `milliseconds` (alias `ms`).
- Nonnegative safe integer delay literals and optional caps.
- Exact conversion to milliseconds using `BigInt` multiplication to detect
  overflow above `Number.MAX_SAFE_INTEGER`.
- Cap masking: when both revisions yield the same effective elapsed wait after
  applying their respective caps (or when the unchanged literal is `0`), no drift
  finding is emitted.
- Correctly rescaled literals (for example, `2` seconds to `2000` milliseconds)
  produce no drift finding.

## Incomplete cases

The result status is `incomplete` when any diagnostic has code `incomplete`:

- `incomplete-inventory`: either revision inventory is marked incomplete.
- `duplicate-identity`: duplicate policy identities or duplicate retry positions
  appear within a revision.
- `missing-policy`: a policy identity appears in only one revision.
- `missing-evidence`: defaults are unresolved, the schedule is absent, or a
  literal delay or source coordinate is missing.
- `unknown-unit`: either declared unit is missing or outside the supported set.
- `partial-schedule`: a policy is marked incomplete or a retry position exists in
  only one revision. Matched positions are still evaluated.
- `invalid-duration`: a delay literal or cap is negative, non-integer, or not a
  safe integer.
- `unsafe-conversion`: scaling a seconds value to milliseconds exceeds
  `Number.MAX_SAFE_INTEGER`.

Malformed normalized record shapes and unsafe source paths are rejected with an
`invalid normalized input` error.

## Limitations

This helper operates offline on caller-normalized static declarations only. It
does not parse source code, infer missing units or defaults, change error
taxonomy, modify live retry execution, or alter application timeout defaults.
Sub-millisecond units, fractional durations, jitter distributions, and live
runtime verification remain outside this module's scope.
