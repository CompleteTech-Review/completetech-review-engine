---
'@ctr/evidence': minor
---

Add bounded, schema-validated ESLint and Vitest JSON normalizers with explicit
caller-provided provenance and changed-range mapping. Preserve file-level Vitest
failures whose nested-hook details are absent, respect final passed retry outcomes
while validating historical errors, and convert exclusive ESLint endpoints before
matching changed lines. Accept real ESLint suppressed diagnostics as validated,
inert entries, and truncate long real Vitest failure messages and test names
under a separate raw bound instead of rejecting the report. This library does not establish
runtime ingestion, encrypted persistence or execution of the reported tool.
