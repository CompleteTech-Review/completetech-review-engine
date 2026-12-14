# JourneyWise manifest example

Refs #493 and #790. This passive example illustrates JourneyWise using the
[replacement V1 contract](agent-manifest-contract.md). It is not a registered
specialist, an enabled runtime configuration, or acceptance of #493. The original
Spec v1.2 §6 and §6A remain unavailable; this example does not establish their
requirements. The illustrative paths, identifiers, severity, budget and versions
below are choices for the example, not approved operational policy. References
are unresolved identifiers; they do not install or execute tools or workflows.

The issue names flow and UI-state review and analytics event schemas as baseline
inputs, with Playwright journeys, screenshots and traces as enhanced inputs. The
contract's tier arrays contain tool identifiers rather than evidence descriptions;
the identifiers below are illustrative and do not establish evidence collection.
Fusion is illustrative eligibility only: the issue's low-risk and mandatory-change
conditions require runtime policy beyond this schema.

```json
{
  "schemaVersion": 1,
  "key": "journeywise-example",
  "name": "JourneyWise example",
  "version": "1.0.0",
  "scope": "Illustrative UX and usability review; references are examples only.",
  "disciplines": ["ux", "usability"],
  "applicability": {
    "paths": ["**/*"],
    "languages": [],
    "changeSignals": []
  },
  "evidenceByTier": {
    "0": ["flow-review-example", "ui-state-review-example", "analytics-schema-example"],
    "1": ["playwright-journeys-example", "screenshots-example", "traces-example"],
    "2": []
  },
  "rubricRef": { "key": "journeywise-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "journeywise-interview-example", "version": "1.0.0" },
  "severityMap": { "usability/example": "medium" },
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

This document is outside the direct `schemas/examples` inventory and is not
validated by its inventory test. Moving a reviewed example there requires the
#790 owner to add its exact filename to the shared expected inventory in the
same integration change. Schema validation alone would not resolve references or
prove runtime behavior, conditional fusion, version registration or the original
specification's evidence table.
