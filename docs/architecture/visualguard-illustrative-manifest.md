# VisualGuard illustrative manifest

Refs #489. This staged example expresses the issue's UI and visual-design scope
using the repository's replacement V1 manifest shape. The paths, severity rules,
budget, and versioned references below are illustrative engineering choices, not
accepted product defaults. Tool names and references are identifiers only: they do
not install, invoke, or establish the availability of any tool or definition.

```json
{
  "schemaVersion": 1,
  "key": "visualguard-example",
  "name": "VisualGuard example",
  "version": "1.0.0",
  "scope": "Illustrative UI and visual design review.",
  "disciplines": ["visual-design"],
  "applicability": {
    "paths": ["**/*.css", "**/*.scss", "**/*.tsx", "**/*.jsx"],
    "languages": [],
    "changeSignals": []
  },
  "evidenceByTier": {
    "0": ["stylelint", "design-token-checks"],
    "1": ["storybook", "playwright-screenshots", "pixelmatch", "chromatic"],
    "2": []
  },
  "rubricRef": { "key": "visualguard-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "visualguard-interview-example", "version": "1.0.0" },
  "severityMap": {
    "visual-design/token-drift": "medium",
    "visual-design/visual-regression": "medium"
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

The V1 fusion flag cannot express the issue's condition that fusion is eligible on
low-risk diffs unless the agent is mandatory for the change; enforcing that rule
remains runtime work. Likewise, empty language and change-signal lists impose no
restriction under the replacement contract and are not a complete applicability
policy. Enhanced evidence is conditional on customer CI providing it; pixelmatch
or Chromatic are alternatives, not a requirement to use both.

This file is staged outside the direct `schemas/examples` inventory. The #790
owner must add a validated JSON example to that inventory and update its exact
expected membership as a single-writer handoff if the example is adopted. Schema
validation alone cannot register or execute an agent, resolve references, or prove
original §6/§6A compliance. The original specification and runtime acceptance
criteria remain open; this illustration does not complete #489.
