# SignalWatch manifest example

Refs #550, #790 and #236. This passive example illustrates the
[replacement V1 contract](agent-manifest-contract.md) for the SignalWatch scope
in #550. It is not a recovered Product Spec v1.2 §6 or §6A, a registered agent,
or a claim that the issue is complete. The original specification remains
unavailable. The example does not install, configure or run any tools.

```json
{
  "schemaVersion": 1,
  "key": "signalwatch-example",
  "name": "SignalWatch example",
  "version": "1.0.0",
  "scope": "Illustrative review of observability, logging and monitoring changes.",
  "disciplines": ["observability", "logging", "monitoring"],
  "applicability": {
    "paths": ["monitoring/**", "observability/**", "logging/**"],
    "languages": ["yaml"],
    "changeSignals": ["configuration-change"]
  },
  "evidenceByTier": {
    "0": ["promtool", "structured-log-schema-validation"],
    "1": ["telemetry-integration-tests", "grafana-comparison", "prometheus-comparison"],
    "2": []
  },
  "rubricRef": { "key": "signalwatch-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "signalwatch-interview-example", "version": "1.0.0" },
  "severityMap": {
    "signalwatch/invalid-monitoring-config": "high",
    "signalwatch/inconsistent-log-schema": "medium"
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
  "workflowRef": { "key": "review-verify-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The paths, language, change signal, severity rules and values, budget, version,
references and output are illustrative assumptions, not approved SignalWatch
policy or resolved definitions. Under the replacement contract, populated
applicability dimensions combine with AND; matching and signal interpretation
belong to a router. This narrow selection is not a complete applicability policy.
The evidence identifiers for #550 follow the
[canonical SignalWatch manifest](../../schemas/specialists/agent-signal-watch.v1.json).
Tier 1 illustrates enhanced customer CI evidence, and tier 2 is empty.
It does not establish that these tools exist, run, or produce evidence, or that
the unavailable §6A table has been satisfied.

Issue #550 describes fusion eligibility on low-risk diffs unless the agent is
mandatory for the change. The V1 boolean cannot encode that condition: `true`
only declares eligibility, with per-agent attribution. A separate policy and
runtime decision would need to apply the low-risk and mandatory conditions. The
schema also cannot resolve references or enforce budgets. The implemented
[V1 conformance harness](agent-manifest-conformance.md) checks the canonical
SignalWatch declaration as part of the specialist inventory; this illustrative
example is separate from that inventory. Schema validity alone does not register
a version or complete the issue. Verification against the original §6 and §6A
still depends on #236.
