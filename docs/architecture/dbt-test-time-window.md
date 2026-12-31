# dbt test retention windows

`compareDbtTestTimeWindows` compares caller supplied before and after inventories.
Each inventory explicitly assigns finite lookbacks and declared retention horizons
to stable source IDs. The helper does not parse dbt manifests, infer source
assignments, resolve inherited filters, or inspect SQL.

Only check IDs that covered their complete before retention horizon are baseline
checks. After coverage can be carried forward by one or more checks with that
same declared `check_id`; overlapping lookbacks use the largest known duration.
A different check identity cannot substitute. For a retained source, findings
report the newly uncovered part of the after retention horizon, bounded by the
before coverage. A shorter after retention horizon naturally limits the reported
duration.

Durations use positive safe integer counts in minutes, hours, days, or weeks.
Inventories are bounded to 5,000 sources and tests and 20,000 source assignments;
malformed, duplicate, unresolved, or incomplete explicit assignments are
rejected. An unknown inherited filter produces a diagnostic and suppresses a
finding for that check because effective coverage is unresolved. Findings and
diagnostics are sorted deterministically.

All output is capped at `model_inferred`. The helper does not execute tests,
establish test success, infer retention policy, assign retention periods, analyze
SQL, or connect to a live system. Callers must provide the check identity,
source-to-test assignments, effective finite lookback, filter resolution, and
per-source horizons.
