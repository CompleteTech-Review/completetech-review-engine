# StatefulSet selector changes across Helm renders

A chart can change both `spec.selector.matchLabels.app` and the pod label
`app` from `db` to `storage`. The pods still match, but the proposed
StatefulSet changes an immutable field. The internal helper
`compareHelmStatefulSelectorImmutability` reports
`statefulset-selector-changed` with the resource identity, sorted changed keys
and both template paths and document indexes. It omits label values and raw
document contents.

## Matching resources

Supply `before` and `after` using the [render inventory](helm-render-inventory.md)
input format. Attach the decoded `spec.selector` as `selector` on each StatefulSet
document. Each inventory validates its chart and revision against its own
validation envelope. The helper keeps validation diagnostics separate by side.
Chart names must agree. Chart versions and render revisions may differ.

The caller supplies `renderContext.before` and `renderContext.after` identifiers
covering relevant render inputs. Unequal identifiers produce
`incomparable-render-context`. Incomplete or failed renders produce
`render-unavailable`. Neither case produces findings.

Only `apps/v1` StatefulSets present on both sides under the same namespace, kind
and name qualify. An omitted namespace stays distinct from `default`. Moving a
document preserves identity. Renames and namespace moves count as removals and
additions. Duplicate identities produce an `ambiguous-statefulset` diagnostic
with sorted locations for the affected side. Other retained identities remain
comparable.

## Selector comparison and limits

- Map order and expression order are immaterial. Each `In` or `NotIn`
  requirement needs a nonempty array of strings. Values compare as sets.
  `Exists` and `DoesNotExist` accept omitted or empty value arrays.
- Requirements on the same key retain their multiplicity. Changing a key,
  operator or value set changes the structure. Replacing a label with an
  equivalent single-value `In` requirement also changes the structure.
- Missing or empty selectors, unknown fields, unsupported operators and
  malformed requirements produce `unsupported-selector` for that side. A
  partially understood selector cannot produce a finding.
- Inventory limits apply, including 10,000 templates, documents and report
  entries per render. Across assessed selectors each render allows 10,000
  label entries, 10,000 expressions and 10,000 values before deduplication.
  Keys use the inventory identifier format. Values allow up to 256 characters.
  Invalid envelopes and exceeded collection limits throw a generic input error.

The evidence ceiling is `static_tool`. The caller is responsible for provenance
and completeness. This offline comparison does not run Helm, query a cluster,
validate Kubernetes syntax or predict upgrade or deployment results.
[Workload label matching](helm-selector-regressions.md) and
[Service selection](helm-service-port-retarget.md) remain separate checks.
