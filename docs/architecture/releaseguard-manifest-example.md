# ReleaseGuard manifest example

Refs #584 and #790. This passive illustration uses the [replacement V1
contract](agent-manifest-contract.md), not a recovered copy of Product Spec v1.2
§6 or §6A. It does not register or enable a specialist, resolve references, run
any tools, or establish conformance with the original specification. The shared
inventory harness from #1393 is integrated; this example is outside that inventory
and does not establish acceptance of #790.

The issue names baseline evidence and enhanced customer CI evidence. The example
places the named baseline identifiers in tier 0 and the enhanced identifiers in
tier 1; tier 2 is empty. These are illustrative identifiers, not tool integrations
or evidence that any checks ran. Changesets and semantic-release are represented
as separate identifiers, without asserting that both are required. The original
§6A table is unavailable, so its exact mapping cannot be verified.

```json
{
  "schemaVersion": 1,
  "key": "releaseguard-example",
  "name": "ReleaseGuard example",
  "version": "1.0.0",
  "scope": "Illustrative review of release management and backward compatibility.",
  "disciplines": ["release-management", "backward-compatibility"],
  "applicability": {
    "paths": ["**/*"],
    "languages": [],
    "changeSignals": []
  },
  "evidenceByTier": {
    "0": ["oasdiff", "buf-breaking", "changesets", "semantic-release", "export-surface-diff"],
    "1": ["cargo-semver-checks", "migration-tests", "compatibility-tests"],
    "2": []
  },
  "rubricRef": { "key": "releaseguard-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "tech-writer-interview-example", "version": "1.0.0" },
  "severityMap": {
    "compatibility/breaking-change": "high",
    "release/missing-release-note": "low"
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

The broad path and empty language and signal lists are placeholders, not a
complete applicability policy. Exact paths, languages, signals, severity rules,
weight, budget, preset, outputs and versioned references require owner decisions;
the references are not asserted to exist. The V1 fusion boolean cannot express
#584's condition: fusion is eligible on low-risk diffs unless the review is
mandatory for the change. `true` only illustrates the field; it does not implement
that condition or authorize fusion. Routing, evidence availability, reference
resolution, registration, conformance and runtime behavior remain separate work.
