# Prometheus group rule limit comparison

`comparePrometheusGroupRuleLimits` compares caller-normalized inventories of Prometheus rule groups. A group is matched by the tuple `(source, file, group)`, so groups with the same name in separate files remain distinct. The helper reports a newly finite limit when a previously caller-confirmed effective limit was unlimited, and reports a finite limit only when its value is lower than the previous finite value. Zero is finite; larger and unchanged finite limits do not produce a finding.

The input uses an explicit limit state: `finite` with a nonnegative integer value, `unlimited` when the caller has confirmed the effective configuration is unlimited, or `unknown` / `unresolved` when it cannot be determined. Unknown and unresolved states are never interpreted as unlimited. A matched group with either state makes the comparison uncertain. Duplicate group identities are ambiguous and also make the comparison uncertain. Incomplete, omitted, or parse-failed inventories prevent comparison.

Each finding includes the group source, file, group name, group location, prior and current limit states, and sorted affected rule identities (`kind`, `name`, and line). Expressions and label values are not accepted by the input model or returned. Results are bounded to 1,000 changes and 100 affected rule identities per change, with truncation flags.

The evidence ceiling is `static_tool`. This internal module does not parse YAML, establish inventory completeness or provenance, invoke `promtool`, or predict runtime series loss. Callers must establish whether an effective group limit is truly unlimited and provide complete normalized observations.
