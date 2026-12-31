# dbt source freshness filter comparison

`compareDbtSourceFreshnessFilters` compares caller-normalized effective row-filter identities for retained dbt sources. Sources match by the full qualified `unique_id`, including package name, so similarly named tables in separate packages remain independent. A filter is represented as `resolved` with an opaque identity, `absent`, or `unknown`. Callers resolve inherited settings before passing them to this helper; unresolved macros must be represented as unknown.

The helper reports a filter introduced, removed, or changed only when both sources have known active freshness checks. A check is active when at least one effective `warn_after` or `error_after` threshold is present. Disabled checks and checks without thresholds are diagnosed as inactive; unavailable inherited thresholds and unknown filters receive diagnostics. Unknown information never becomes an apparent filter removal. Findings do not state that a filter change weakens freshness, and outputs omit filter identities and SQL.

All output is labeled `model_inferred`. The helper does not parse dbt project files, resolve macros or inheritance, execute dbt, connect to a database, or run a freshness query. It does not change public package exports.
