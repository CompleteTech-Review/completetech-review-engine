# Offline queue message retention review

`reviewQueueRetention` compares caller supplied queue message retention with explicit minimum processing or recovery windows. Queue identity is the exact `(scope, name)` pair, and settings and minimums must share one configuration revision. Only fixed units (`ms`, `s`, `m`, `h`, `d`, `w`) are accepted; integer values are converted to milliseconds only when the result is a safe integer. Equal durations pass, and an explicit retention shorter than a supplied minimum produces a `retention-below-minimum` observation.

Absent, conflicting, inherited, unknown, and missing observations stay unresolved. The review never fills in vendor defaults. Retention remains separate from visibility timeouts and queue capacity. Results include caller supplied source coordinates and `model_inferred` evidence; a finding does not establish that any message expired.

This is an offline comparison of normalized caller input. It does not connect to a broker, parse or authenticate configuration, verify source locations or revisions, inspect messages, run recovery drills, or change worker policy. The caller must independently authorize and bind settings, minimum windows, revision and source coordinates to the reviewed change.
