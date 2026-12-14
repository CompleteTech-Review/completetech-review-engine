# ScaleArchitect manifest example

Refs #526 (`CTR-E15-F12-T01`), #790; CTR-REQ-002, CTR-REQ-024 and
CTR-REQ-043.

This passive example illustrates the published [V1 manifest contract](agent-manifest-contract.md)
for a scalability and distributed systems review. It is an engineering illustration,
not a recovered Product Spec v1.2 §6 or §6A manifest, a registered specialist, or
an executable configuration. The original sections are unavailable. Validation
against the [published schema](../../schemas/agent-manifest.v1.schema.json) checks
shape, not whether the identifiers resolve or the issue is complete.

```json
{
  "schemaVersion": 1,
  "key": "scale-architect-example",
  "name": "ScaleArchitect fictional example",
  "version": "1.0.0",
  "scope": "Illustrative review of scaling and distributed systems.",
  "disciplines": [
    "scalability"
  ],
  "applicability": {
    "paths": [
      "**/*.yaml"
    ],
    "languages": [
      "yaml"
    ],
    "changeSignals": [
      "scaling-change"
    ]
  },
  "evidenceByTier": {
    "0": [
      "hpa-manifest-validation",
      "queue-config-review",
      "cache-config-review"
    ],
    "1": [
      "k6-stress-tests",
      "toxiproxy",
      "broker-diagnostics"
    ],
    "2": []
  },
  "rubricRef": {
    "key": "documentation-review-example",
    "version": "1.0.0"
  },
  "interviewRubricRef": null,
  "severityMap": {
    "scaling/capacity": "medium"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": {
    "eligible": true,
    "attribution": "per-agent"
  },
  "defaultPreset": {
    "key": "balanced-example",
    "version": "1.0.0"
  },
  "workflowRef": {
    "key": "review-verify-example",
    "version": "1.0.0"
  },
  "outputs": [
    "findings"
  ]
}
```

## Reading the example

- The YAML path, language and change signal are illustrative filters, not an
  exhaustive routing policy. The schema validates their shapes, not matching or
  signal detection. The contract combines populated dimensions with AND; actual
  matching is delegated to a router.
- Tier 0 names the HPA manifest, queue and cache reviews requested by #526. The
  three enhanced CI evidence identifiers are placed in tier 1 as an assumption;
  tier 2 is empty. These labels do not install, invoke or grant access to tools,
  and their placement does not establish the unavailable §6A table.
- The severity rule, weight and budget ceilings are arbitrary examples, not
  approved policy or measured allocations. The preset, workflow, rubric and
  output identifiers are illustrative and may not resolve. A null interview
  rubric records an absent reference in this example, not completion of the
  separate interview-rubric work.
- `fusion.eligible` illustrates eligibility and per-agent attribution. The V1
  schema has no field for the issue's conditional rule: low-risk diffs are
  eligible unless the specialist is mandatory for the change. The example does
  not implement or prove that condition.

The example is outside the conformance inventory. Schema validity alone does not
register a version, enforce budget or fusion rules, provide evidence, or satisfy
#526. The dependency #790 and the remaining specialist implementation and
acceptance work retain their own status.
