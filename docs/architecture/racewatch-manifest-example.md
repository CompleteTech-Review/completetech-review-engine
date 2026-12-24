# RaceWatch manifest example

This passive example illustrates the published v1 manifest shape for concurrency and asynchronous processing. It is not a registered specialist, an executable configuration, or a reconstruction of the original specification. References, paths, languages, signals, severity values, budgets and evidence tier placement are illustrative assumptions, not approved product settings. In particular, the issue names enhanced evidence sources but does not establish their individual tier assignments here.

```json
{
  "schemaVersion": 1,
  "key": "race-watch",
  "name": "RaceWatch",
  "version": "1.0.0",
  "scope": "Concurrency and asynchronous processing",
  "disciplines": [
    "concurrency"
  ],
  "applicability": {
    "paths": [
      "**/*"
    ],
    "languages": [
      "go",
      "rust",
      "java"
    ],
    "changeSignals": [
      "shared-state",
      "locking",
      "async"
    ]
  },
  "evidenceByTier": {
    "0": [
      "shared-state-review",
      "locking-review"
    ],
    "1": [
      "go-race-detector",
      "thread-sanitizer",
      "loom",
      "jcstress"
    ],
    "2": []
  },
  "rubricRef": {
    "key": "security-review-example",
    "version": "1.0.0"
  },
  "interviewRubricRef": null,
  "severityMap": {
    "race": "high",
    "deadlock": "high"
  },
  "budgetWeight": 1.5,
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

The tier arrays name possible evidence sources; they do not run tools or establish that evidence exists. The baseline labels represent shared-state and locking review. The example uses placeholder rubric, preset and workflow references from the dedicated schema example; their presence does not establish that those references resolve. The broad path is illustrative and does not define production applicability.

The schema accepts a positive weight and a fusion eligibility boolean. It does not encode the issue's conditional rule that fusion is eligible on low-risk diffs unless the agent is mandatory for the change. Runtime selection, evidence provenance, conditional fusion, reference resolution, conformance and versioned registration remain separate acceptance work. Schema validation alone does not demonstrate those behaviors.
