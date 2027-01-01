# dbt accepted-values threshold drift

`compareDbtTestThresholdDrift` compares explicit `accepted_values` tests on retained dbt models and columns using two caller-supplied, decoded manifests (`base` and `head`). It is a bounded internal helper in `@ctr/evidence` and does not change package exports, read external files, run dbt, or choose governance policy.

## Matching and semantics

- Models match by exact `uniqueId` and normalized `version` (`null` when omitted). Only models present uniquely in both manifests are eligible for comparison.
- When a model explicitly provides `columns`, only columns present in both manifests are compared. Removed models and removed columns produce no drift findings.
- `accepted_values` tests bind by stable `uniqueId`, `modelId`, normalized `modelVersion`, and `columnName`. Non-`accepted_values` tests are validated structurally and ignored.
- Filter scope (`where`) is trimmed and whitespace-collapsed for comparison. Different filter scopes are reported as `unmatched-filter` diagnostics rather than drift findings.
- Literal values preserve their exact primitive type (`string`, finite `number`, `boolean`, `null`) and ignore ordering and duplicates. `-0` is normalized to `0`.
- Newly admitted values are reported in `findings`: `accepted-values-widened` when the head set is strictly larger than the base set, and `new-accepted-values` when at least one new literal (including a retyped literal such as `1` to `'1'`) is admitted without increasing total cardinality.
- Test removals (`removedTests`) and severity changes (`severityChanges`) are reported in separate collections from value drift.

## Uncertainty and privacy

- Incomplete manifests (`complete: false`), missing `values` arrays (`incomplete-test`), dynamic expressions (`dynamic: true`, non-primitive objects/arrays, or Jinja delimiters in `values`/`where`), unmatched filters (`unmatched-filter`), and duplicate model or test bindings (`ambiguous-duplicate`) remain uncertain and emit diagnostics instead of drift findings.
- Raw business literal values are never included in `findings`, `removedTests`, `severityChanges`, or `diagnostics`; outputs report counts and source references only.
- All results carry `evidenceLevel: 'model_inferred'` and advisory flags (`advisory: true`). They do not prove that dbt ran, tests passed, or any governance or compliance policy is satisfied.

## Assumptions and limits

- Inputs are capped at 5,000 models per manifest, 5,000 tests per manifest, 20,000 column entries and 20,000 accepted-value entries across both manifests, 512 characters for identifiers/names/source references, 128 characters for versions, and 2,048 characters for `where` filters.
- Callers must supply complete, decoded manifests with accurate `complete` flags, `sourceRef` values, and `dynamic` markers for any expressions already parsed out of SQL/Jinja.
- SQL filter equivalence is intentionally conservative: syntactically different filters with equivalent meaning are treated as `unmatched-filter` rather than guessed to be equal.
