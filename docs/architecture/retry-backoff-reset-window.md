# Retry backoff reset window

`assessRetryBackoffResetWindows` compares caller-normalized retry schedules with
an explicit attempt counter reset interval. It does not inspect source code or
run retry logic. Each policy supplies an identity and source location, a nominal
attempt cap including the initial attempt, a reset interval, a boundary rule,
a clock origin, and one exact post-failure wait for every possible attempt.
Every duration has an explicit `ms` or `s` unit and is converted only when the
result is a safe integer.

The caller must establish `clockOrigin: 'after-failure'`: the reset clock starts
when an attempt fails, and waiting for the next scheduled attempt counts toward
the interval. An inclusive boundary resets when a wait is equal to or longer
than the interval; an exclusive boundary requires a strictly longer wait. A
reset is reported only for a gap that schedules another attempt before the
nominal cap. The last gap is explicitly terminal and cannot trigger a retry,
so a reset reached only there is not reported. The schedule must contain exactly
one gap per possible attempt, with retries scheduled for all but the final gap.

An unknown clock origin, missing gap, malformed schedule length, or unsafe unit
conversion is inconclusive. The helper does not infer units, clock behavior,
randomized delays, schedules, or library defaults. It reports each policy
independently with `static_tool` evidence and normalized source attribution;
the evidence level does not prove that a static tool ran or that runtime behavior
matches the caller's normalized input. The caller remains responsible for
binding identities, source locations, and exact schedules to the reviewed
snapshot. No retry, timer, or external system is invoked.
