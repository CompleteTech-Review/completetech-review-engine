# Prometheus alert rule annotation coverage

`compareAlertRuleAnnotationCoverage` compares two caller-normalized Prometheus
alert inventories with an explicit caller-supplied notification template
requirement inventory. It reports a key only when the key was present on the
base declaration, is absent from the retained head declaration, and is
explicitly required by a template record joined by `(ruleset, group, alert)`.
Each result includes the current producer declaration location and the template
consumer location. A same-name alert in another group is a separate identity.

## Input assumptions and outcomes

- Annotation keys are already normalized into unique key sets. The module does
  not parse annotation values or template syntax.
- Each template requirement names exactly one declared alert identity, a
  template identity and consumer location, and the keys it requires. A complete
  inventory means the caller considers this list exhaustive for the comparison.
- Missing producer declarations, dynamic references and duplicate declarations
  are reported in `inconclusive`. Multiple templates can independently require
  keys from the same alert. Requirement and rule order does not affect output.
- Omitted or failed rule inventories, and omitted or incomplete template
  inventories, return `status: 'incomplete'` without findings.
- Removing an annotation that no requirement names does not produce a finding.

The inventory is bounded to 10,000 rules or requirements and 1,000 keys per
record. Identifiers and relative file paths use the same validation limits as
`prometheus-alert-loss`.

## Evidence ceiling

The evidence ceiling is `static_tool`. This internal helper trusts the
caller-normalized inventories and their completeness claims. It does not parse
Prometheus rules, evaluate templates, infer mandatory keys, verify provenance,
make notification decisions or send notifications.
