# dbt incremental predicate lookback windows

`compareDbtIncrementalPredicateWindows` compares caller-decoded metadata for
retained dbt models by exact `unique_id`. Each side supplies the effective
materialization, event-time column, time basis, explicit lookback and
late-arrival requirement. Fixed minute, hour, day and week durations are
normalized independently to minutes with safe integer arithmetic. A finding is
emitted only when the base window met the supplied requirement and the head
window falls below it. A shorter window that still meets the requirement is
clean.

Changed or unavailable event-time columns, non-incremental models, missing
metadata, calendar-relative or otherwise unsupported duration expressions, and
incomplete inventories are reported as diagnostics. Diagnostics make the
overall status inconclusive; they do not imply a shortfall. Results are sorted
deterministically and bounded to 5,000 models per inventory. Duplicate or
malformed records are rejected.

This internal helper compares configuration evidence only and caps all output
at `model_inferred`. It does not parse dbt manifests or SQL, execute models,
inspect data, establish actual arrival delays, or claim that rows were lost.
Callers are responsible for supplying complete inventories, the effective
independently normalized configuration, comparable time bases, and a suitable
late-arrival requirement. It has no external tool integration or runtime
wiring.
