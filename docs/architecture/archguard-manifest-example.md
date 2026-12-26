# ArchGuard manifest example

Refs #479. This passive illustration uses the replacement V1 contract in
[agent-manifest-contract.md](agent-manifest-contract.md). It is not a registered
or executable specialist. References, applicability filters, severity rules,
budget values and preset are examples, not approved operational policy. The
original Spec v1.2 §6/§6A remains unavailable; this example does not establish
issue acceptance or conformance to that original spec.

The issue names dependency-cruiser, Madge, go list, cargo metadata, tree-sitter
import graph and Mermaid as baseline evidence, and ArchUnit on compiled Java as
enhanced CI evidence. The identifiers below are declarations only; they do not
install, invoke, or grant permission to run those tools. The example's fusion
flag expresses eligibility only: the issue excludes mandatory changes from
fusion and limits eligibility to low-risk diffs. The V1 boolean cannot encode
those conditions, which remain a runtime obligation.

```json
{
  "schemaVersion": 1,
  "key": "archguard-example",
  "name": "ArchGuard example",
  "version": "1.0.0",
  "scope": "Illustrative review of software architecture and system design.",
  "disciplines": ["architecture"],
  "applicability": {
    "paths": ["**/*"],
    "languages": [],
    "changeSignals": []
  },
  "evidenceByTier": {
    "0": [
      "dependency-cruiser",
      "madge",
      "go-list",
      "cargo-metadata",
      "tree-sitter-import-graph",
      "mermaid"
    ],
    "1": ["archunit"],
    "2": []
  },
  "rubricRef": { "key": "archguard-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "archguard-interview-example", "version": "1.0.0" },
  "severityMap": { "architecture/example": "medium" },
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

This document is outside the direct `schemas/examples` inventory. Adding a
standalone example there requires the #790 owner to add its filename to the
harness's explicit expected inventory in the same integration change. The
example does not establish actual applicability rules, severity and budget
policy, resolved references, conditional fusion enforcement or evaluation. A
separate [ArchGuard declaration](../../schemas/specialists/agent-arch-guard.v1.json)
is included in the specialist inventory; this illustrative manifest is not that
declaration.
