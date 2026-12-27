# RaceWatch manifest example

This passive example illustrates the published v1 manifest shape for concurrency and asynchronous processing. It is not a registered specialist, an executable configuration, or a reconstruction of the original specification. References, paths, languages, signals, severity values, budgets and evidence tier placement are illustrative assumptions, not approved product settings. In particular, the issue names enhanced evidence sources but does not establish their individual tier assignments here.

The [canonical RaceWatch declaration](../../schemas/specialists/agent-race-watch.v1.json) has key `race-watch`, version `0.2.0`, and discipline `race-watch`. The example below has a distinct key and does not replace that declaration. See the [specialist inventory](specialist-inventory.md).

```json
{
  "schemaVersion": 1,
  "key": "race-watch-example",
  "name": "RaceWatch",
  "version": "1.0.0",
  "scope": "Concurrency and asynchronous processing",
  "disciplines": ["concurrency"],
  "applicability": {
    "paths": ["**/*"],
    "languages": ["go", "rust", "java"],
    "changeSignals": ["shared-state", "locking", "async"]
  },
  "evidenceByTier": {
    "0": ["shared-state-review", "locking-review"],
    "1": ["go-race-detector", "thread-sanitizer", "loom", "jcstress"],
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
  "outputs": ["findings"]
}
```

The tier arrays name possible evidence sources; they do not run tools or establish that evidence exists. The baseline labels represent shared-state and locking review. The example uses placeholder rubric, preset and workflow references from the dedicated schema example; their presence does not establish that those references resolve. The broad path is illustrative and does not define production applicability.

The [inventory conformance test](agent-manifest-conformance.md) validates the canonical declaration against the published schema and runtime parser and checks its catalog identity. A trusted operator can use the [registration path](../operations/register-specialists.md) to register the versioned inventory. The [fusion eligibility check](specialist-eligibility.md) is available for low-risk changes and rejects mandatory specialists; its caller must supply trusted inputs and apply the result. The schema's eligibility boolean alone does not encode those conditions.

Executable reference resolution, evidence provenance and runtime integration remain open work. Schema validation, registration and eligibility checks alone do not establish executable review capability.
