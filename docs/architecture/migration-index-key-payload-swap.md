# Migration index key payload swaps

`analyzeMigrationIndexKeyPayloadSwaps` compares caller-normalized index inventories before and after a migration. It reports an ordered key column that is no longer a key and appears in that same index's `INCLUDE` payload. This catches a role shift even when the index still mentions the same overall columns.

Indexes are matched by exact, case-sensitive schema, table and index name. Identical index names on separate tables or schemas are independent. Explicit column renames are supplied by the caller and applied only within the same table; the helper does not infer renames. A diagnostic identifies the first moved key position (one-based), the preceding key prefix, and subsequent old key columns also moved to the include list. Reordering or adding included columns alone does not produce a diagnostic.

Both inventories must be marked complete. Each side accepts at most 10,000 index definitions; each index can have at most 10,000 key and include entries. Rename lists are limited to 10,000 entries, source references to 100, identifiers to 256 characters, and source paths to 512 characters. Malformed or duplicate definitions and conflicting renames throw. Output diagnostics and sources are deterministic, and inputs are not mutated.

Expression keys are represented without an identity. If either definition has an expression key, that index comparison is skipped because the helper cannot establish expression identity or key correspondence. Missing indexes, non-include removals, changed index names, and other definition changes do not establish this specific finding. Source references are caller-supplied migration locations and are attached to each finding; this helper does not parse SQL or prove that a source line caused the definition.

The result carries `validatorVersion: '1.0.0'` and `maxEvidenceLevel: 'static_tool'`. These fields describe the helper's output ceiling; they do not prove execution, source relevance, index validity, query-plan changes, or runtime impact. The helper is internal to the evidence package and is not integrated into DataGuard or a live migration runner.
