# dbt source test column retarget

`detectDbtSourceTestColumnRetarget` detects a retained dbt generic test that changes which column of a classified source it covers, leaving that `(source_id, column_name, test_kind)` tuple without active coverage.

## Design

- **Explicit metadata joins only.** Callers supply normalized `before` and `after` manifests (sources and generic test attachments) plus an independent list of per-column classifications. Sources are keyed by exact package-qualified `unique_id` (`source.<package>.<source>.<table>`), so same-named sources in separate packages never collide.
- **Aggregate coverage check.** Active coverage is counted across enabled, resolved, source-scoped tests by `(source_id, column_name, test_kind)`. A column swap, an equivalent replacement test, or a second enabled test remaining on the original column preserves coverage and emits no finding.
- **Distinct disabled status.** When a retained test retargets to another column on the same source and no enabled test of the same kind remains on the original column, the finding records `test_id`, `source_id`, `previous_column`, `new_column`, `classification`, and `status` (`retargeted-active` or `retargeted-disabled`).
- **Missing metadata and model tests.** Source-scoped tests with missing `attached_node`, missing `column_name`, or `scope: 'unknown'` emit `missing-attachment-metadata` diagnostics. Attachments referencing a source absent from that manifest emit `unresolved-source` diagnostics. Model-level tests (`scope: 'model'`) are ignored without findings or diagnostics.
- **Ambiguous identities rejected.** Duplicate source IDs, duplicate test IDs, duplicate `(source_id, column_name)` classification entries, and source entries whose `unique_id` does not match `source.<package>.<source>.<table>` throw `invalid dbt source test column retarget input`.
- **Non-goals.** The helper does not parse SQL, execute dbt, assign privacy classifications, or make runtime/execution claims.

## Limits and sorting

- Max sources per manifest: `5,000`
- Max tests per manifest: `5,000`
- Max classification entries: `10,000`
- Max identifier, name, and column lengths: `512` characters
- Max classification label length: `128` characters
- Max returned findings: `1,000`
- Max returned diagnostics: `1,000`
- `truncated` is set to `true` if either findings or diagnostics exceed their output cap.
- Findings are sorted by `(source_id, previous_column, test_kind, test_id, new_column)`. Diagnostics are sorted by `(code, side, test_id)`.

## Evidence level

All output is capped at `model_inferred`. Results reflect caller-supplied manifest metadata and do not prove that dbt, warehouse queries, tests, or CI ran.

This is an internal helper in `@ctr/evidence` and does not change package exports.
