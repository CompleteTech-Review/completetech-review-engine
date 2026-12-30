# DataGuard migration index corpus

The inline Vitest corpus pairs caller-normalized before and after index inventories and runs both `compareMigrationIndexAvailability` and `compareMigrationIndexColumnOrder` for each migration. The five synthetic cases cover reordered keys, a retained index becoming invalid and unready, a rename with stable keys, an expression index whose key order is not fully observed, and a corrected migration. The reordered-key case includes identically named indexes in separate schemas to exercise exact schema-scoped identity.

Ground-truth events use the exact `(schema, table, index name, diagnostic category)` tuple. Key-order categories include the prefix change (`reordered`, `replaced` or `shortened`); availability categories use the diagnostic code. The replay reports precision and recall over these definite events. Duplicate predicted tuples can match a labeled tuple once; every extra prediction, including a duplicate, is a false positive. The suite also mutates a prediction to another schema and removes the invalid/unready case to show that schema mistakes and dropped cases reduce recall.

Expression-key and other inconclusive diagnostics are counted separately and do not enter the precision or recall denominators. Stable renames and corrected indexes are clean negative cases. In this corpus the three labeled events are all detected, with precision 1.0 and recall 1.0; this is a small fixture result, not a release floor or a claim about production migrations.

## Fixture assumptions and limits

Inputs are normalized inline, inventories are marked complete except for the represented expression limitation, and source coordinates are synthetic. The rename hint is caller supplied. The corpus does not parse SQL, execute migrations, query PostgreSQL, measure query performance, establish that a migration is operationally safe, or exercise the wider evaluation harness. Broader fixture coverage and integration with database-backed migration capture remain open; no release floor is selected here.
