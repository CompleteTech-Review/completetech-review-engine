# Migration nullability relaxation

`analyzeMigrationNullabilityRelaxation` compares complete caller supplied column
inventories and explicit nullability observations before and after a migration.
Column identity is exact and case sensitive across schema, table and column, so
matching names in separate schemas are independent. A diagnostic is produced only
for an identity present in both inventories with an explicit `not-null` observation
before and an explicit `nullable` observation after.

The check does not infer renames. Additions and drops have no matched identity and
are ignored, as are unchanged and tightened nullability states. Missing observations
and `unknown` states do not establish a loss. Invalid observation flags, duplicate
identities, incomplete inventories, malformed locations and oversized inputs are
rejected. Inventories and observation lists are each limited to 10,000 entries;
identifiers are limited to 256 characters, and migration locations to 100 paths of
at most 512 characters with positive line numbers. Diagnostics sort by full column
identity and locations by path and line. No SQL text is accepted or returned.

This is static evidence based only on caller decoded inventories and observations.
The caller is responsible for completeness, correct decoding, and associating the
supplied migration locations with the reviewed change. The result does not establish
database state, migration execution, application behavior or whether relaxing a
constraint is safe. The helper performs no SQL parsing, database access or migration
execution and defines no blocking policy. Provenance reports
`validatorVersion: '1.0.0'` and `maxEvidenceLevel: 'static_tool'`; it does not prove
that an external tool ran. The helper is standalone and is not integrated into the
DataGuard runtime.
