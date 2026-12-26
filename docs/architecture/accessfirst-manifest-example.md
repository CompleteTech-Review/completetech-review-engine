# AccessFirst manifest example

Refs #880 (`CTR-E15-F06-T01`), #790 and #236. This is a passive,
illustrative V1 document, not a registered manifest or a recovered copy of
Product Spec v1.2 §6A. The original section is unavailable. The
[published schema](../../schemas/agent-manifest.v1.schema.json) and
[replacement contract](agent-manifest-contract.md) define the shape used here;
they do not establish compliance with the original specification.

```json
{
  "schemaVersion": 1,
  "key": "accessfirst-example",
  "name": "AccessFirst example",
  "version": "1.0.0",
  "scope": "Illustrative accessibility review metadata for user interface changes.",
  "disciplines": ["accessibility"],
  "applicability": {
    "paths": ["**/*.html", "**/*.tsx"],
    "languages": ["html", "typescript"],
    "changeSignals": ["ui-change"]
  },
  "evidenceByTier": {
    "0": ["static-semantics", "aria-lint", "wcag-rule-mapping"],
    "1": ["axe-core", "pa11y", "playwright-keyboard-focus"],
    "2": []
  },
  "rubricRef": { "key": "accessfirst-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "accessfirst-interview-example", "version": "1.0.0" },
  "severityMap": {
    "example/keyboard-access": "high",
    "example/accessible-name": "medium"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "balanced-example", "version": "1.0.0" },
  "workflowRef": { "key": "review-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

## Interpretation and limits

- Paths, languages and change signal are illustrative choices, not a complete
  accessibility routing policy. The schema checks their shape; it does not run
  matching or establish which changes are mandatory.
- Tier 0 names the issue's static semantics, ARIA lint and WCAG mapping. Tier 1
  illustrates the enhanced customer CI evidence named in the issue; the empty
  Tier 2 makes no claim about other evidence. These identifiers do not install,
  configure or execute tools, or assert that evidence exists.
- The two severity entries, positive budget weight, numeric budget and preset
  are examples, not approved rule mappings, allocations or operational limits.
  Rubric, interview rubric, workflow, preset and output identifiers are
  placeholders; schema validation does not resolve them.
- The issue describes fusion on low-risk diffs unless mandatory for the change.
  The schema's boolean `eligible` cannot express either condition. `true` here
  illustrates eligibility only; it does not decide that a particular change may
  be fused. Per-agent attribution is declared, not demonstrated.
- This example is not added to the conformance inventory or registered with a
  runtime. Schema validity alone does not satisfy #880, demonstrate the
  conformance harness, or deliver the rubric, evidence integrations or measured
  evaluation floor.
- The merged [#790 conformance harness](agent-manifest-conformance.md) in core
  CI checks all 30 canonical specialist declarations, including AccessFirst,
  against the published V1 schema and runtime parser and for catalog identity.
  It does not validate this illustrative example as a canonical declaration or
  establish runtime outcomes. No remaining #790 acceptance criterion blocks this
  passive example; original-source import and comparison remain open under #236.
