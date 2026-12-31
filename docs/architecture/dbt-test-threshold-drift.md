# dbt accepted-values threshold drift

`compareDbtTestThresholdDrift` compares explicit `accepted_values` tests on retained dbt models and columns using two caller-supplied, decoded manifests (`base` and `head`). It is a bounded internal helper in `@ctr/evidence` and does not change package exports, read external files, run dbt, or choose governance policy.

## Matching and semantics

- Models match by exact `uniqueId` and normalized `version` (`null` when omitted). Only models present uniquely in both manifests are eligible for comparison.
- When a model explicitly provides `columns`, only columns present in both manifests are compared. Removed models and removed columns produce no drift findings.
- `accepted_values` tests bind by `modelId`, normalized `modelVersion`, `columnName`, and test kind, independently of dbt test `uniqueId`. Non-`accepted_values` tests are validated structurally and ignored.
- Filter scope (`where`) is compared after trimming leading and trailing whitespace; internal whitespace is preserved, including in quoted SQL. Different filter scopes are reported as `unmatched-filter` diagnostics rather than drift findings.
- Literal values preserve their exact primitive type (`string`, finite `number`, `boolean`, `null`) and ignore ordering and duplicates. `-0` is normalized to `0`.
- Newly admitted values are reported in `findings`: `accepted-values-widened` when the head set is strictly larger than the base set, and `new-accepted-values` when at least one new literal (including a retyped literal such as `1` to `'1'`) is admitted without increasing total cardinality.
- Test removals (`removedTests`) and severity changes (`severityChanges`) are reported in separate collections from value drift.

## Uncertainty and privacy

- Incomplete manifests (`complete: false`), missing `values` arrays (`incomplete-test`), dynamic expressions (`dynamic: true`, non-primitive objects/arrays, or Jinja delimiters in `values`/`where`), unmatched filters (`unmatched-filter`), and duplicate model or test bindings (`ambiguous-duplicate`) remain uncertain and emit diagnostics instead of drift findings.
- Test IDs are SHA-256 hashes of the binding, independent of dbt test IDs and values. Missing source references produce an empty list; explicit source references are returned as supplied. Outputs include counts and caller-supplied model, column, version, severity, and source metadata. Callers must keep business literals and dbt test IDs out of that metadata to avoid exposing them in results.
- The result and its findings, removed tests, severity changes, and diagnostics carry `evidenceLevel: 'model_inferred'`. Findings, removed tests, and severity changes also carry `advisory: true`; the result and diagnostics do not. They do not prove that dbt ran, tests passed, or any governance or compliance policy is satisfied.

## Assumptions and limits

- Inputs are capped at 5,000 models per manifest, 5,000 tests per manifest, 20,000 column entries and 20,000 accepted-value entries across both manifests, 512 characters for identifiers/names/source references, 128 characters for versions, and 2,048 characters for `where` filters.
- Callers must supply complete, decoded manifests with accurate `complete` flags, `sourceRef` values, and `dynamic` markers for any expressions already parsed out of SQL/Jinja.
- SQL filter equivalence is intentionally conservative: filters that differ after trimming, including in internal whitespace, are treated as `unmatched-filter` even if they have equivalent meaning.
