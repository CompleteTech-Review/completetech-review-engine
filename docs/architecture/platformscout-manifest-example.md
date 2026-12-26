# PlatformScout manifest example

Refs #540 (`CTR-E15-F15-T01`), #790. This passive example illustrates the
[published V1 contract](agent-manifest-contract.md) for compatibility and
cross-platform support. It is an engineering illustration, not a recovered copy
of Spec v1.2 §6A or a registered specialist. The original section is unavailable.

```json
{
  "schemaVersion": 1,
  "key": "platformscout-example",
  "name": "PlatformScout example",
  "version": "1.0.0",
  "scope": "Illustrative compatibility and cross-platform support review.",
  "disciplines": ["compatibility"],
  "applicability": {
    "paths": ["**/*.js", "**/*.ts", "**/*.css"],
    "languages": ["javascript", "typescript", "css"],
    "changeSignals": ["compatibility-change"]
  },
  "evidenceByTier": {
    "0": ["browserslist", "caniuse-lite"],
    "1": [
      "playwright-browser-projects",
      "actions-matrix-builds",
      "emulators",
      "browserstack",
      "sauce-labs"
    ],
    "2": []
  },
  "rubricRef": { "key": "platformscout-rubric-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "platformscout-interview-example", "version": "1.0.0" },
  "severityMap": {
    "compatibility/unsupported-feature": "high",
    "compatibility/partial-support": "medium"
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

The paths, language and signal IDs, severity rules, budget values, preset,
workflow, outputs and reference versions are illustrative assumptions, not
approved routing or policy. The contract combines populated applicability
dimensions with AND; matching and signal interpretation belong to a router.
Tier 0 names the issue's baseline Browserslist/caniuse-lite checks. The example
places the listed enhanced customer CI sources in tier 1 and leaves tier 2 empty;
the issue does not assign each enhanced source to a specific tier. These IDs
are declarations, not integrations or evidence that any tool ran.

The issue calls for fusion on low-risk diffs unless the specialist is mandatory
for the change. The schema's boolean cannot express that condition: `eligible`
is a broad illustrative declaration, and any conditional decision remains with
the policy/router. Similarly, schema validation cannot resolve references,
register a version, enforce a budget, establish evidence quality, or prove
conformance to the unavailable original specification. The interview and review
rubric references are placeholders, not existing definitions. Registration,
actual applicability, severity policy, mandatory-change handling and issue
acceptance remain separate work.
