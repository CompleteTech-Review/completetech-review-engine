# dbt source freshness disablement

`compareDbtSourceFreshnessDisablement` compares the presence of an effective
freshness check for each retained source table. For example, if orders and events
inherit a source check and users has a local check, removing the default produces
two findings. Users keeps its local check.

## Caller contract

Each of `base` and `head` contains a `sources` array. Group tables by
`package_name` and `source_name`. Each group has a `tables` array with the full
dbt `unique_id` on each table (`source.<package>.<source_name>.<table_name>`).
Supply a normalized `freshness` declaration at each scope.

| Declaration                | At source scope        | At table scope                                |
| -------------------------- | ---------------------- | --------------------------------------------- |
| `omitted`                  | No default             | Inherit the source declaration                |
| `disabled`                 | Default explicitly off | Suppress any default                          |
| `resolved`                 | Active default         | Use the local check                           |
| `unknown` or missing field | Extraction unavailable | Extraction unavailable, inheritance uncertain |

The caller must establish that a resolved check has at least one active warning
or error threshold. Only a confirmed omission permits inheritance. If the
controlling declaration is unknown, the helper reports the table ID, side and
scope in an `unavailable-effective-freshness` diagnostic and skips the comparison
for that table. A known local check or explicit disable takes precedence even
when the source default is unknown.

## Findings and limits

Only a known active check becoming inactive produces a finding. An explicit
table disable takes priority when both scopes change (`table-override-disabled`).
Otherwise the table now inherits an inactive or absent default. The finding
identifies whether the previous check came from the source
(`source-default-removed`) or a removed local declaration (`table-check-removed`).
Each finding records both declaration states and the controlling scope in each
revision. Restoring inheritance to an active default or moving an active check
between scopes produces no finding.

Each inventory accepts up to 5,000 groups and 5,000 tables total. Qualified IDs
are limited to 512 characters and must match their group. Duplicate groups,
duplicate tables and malformed declarations reject the input. Added and removed
tables are ignored after validation. Results are ordered by qualified ID, then
base before head for diagnostics. Extra input fields are excluded from output.

This internal helper caps all evidence at `model_inferred`. It leaves
[threshold comparisons](dbt-source-freshness.md) and
[filter comparisons](dbt-source-freshness-filter.md) separate. It does not parse
YAML or Jinja, run dbt, query a warehouse or establish actual data freshness.
Package exports, sandbox integration and UI are unchanged.
