# LocaleGuard manifest illustration

Refs #564 (`CTR-E15-F20-T01`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

This passive example illustrates the [replacement V1 manifest contract](agent-manifest-contract.md)
for internationalization and localization. It is an engineering illustration based on the
issue's stated requirements, not a recovered Product Spec v1.2 §6 or §6A definition.
Those sections are unavailable, so their complete semantics and the issue's full
acceptance cannot be established here. The example is not a registered or executable
agent. The [bounded conformance harness](agent-manifest-conformance.md) for #790
in core CI checks the canonical declaration for
[LocaleGuard](../../schemas/specialists/agent-locale-guard.v1.json) against the V1
schema, parser and catalog. This fenced example is outside the checked inventory.
Original-spec verification and runtime acceptance require separate evidence.

```json
{
  "schemaVersion": 1,
  "key": "localeguard-example",
  "name": "LocaleGuard example",
  "version": "1.0.0",
  "scope": "Illustrative review of internationalization and localization changes.",
  "disciplines": ["internationalization", "localization"],
  "applicability": {
    "paths": ["locales/**", "src/**/*.tsx"],
    "languages": ["typescript"],
    "changeSignals": ["locale-change", "user-visible-text-change"]
  },
  "evidenceByTier": {
    "0": [
      "formatjs-validation",
      "i18next-validation",
      "icu-messageformat",
      "cldr-data",
      "hardcoded-string-detection"
    ],
    "1": ["playwright-pseudolocalization", "playwright-rtl"],
    "2": []
  },
  "rubricRef": { "key": "localeguard-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "localeguard-interview-example", "version": "1.0.0" },
  "severityMap": {
    "locale/invalid-message": "high",
    "locale/hardcoded-string": "medium"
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
  "workflowRef": { "key": "localeguard-workflow-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The paths, language and signal IDs are hypothetical selections, not a complete
routing policy. V1 combines populated applicability dimensions with AND and
alternatives within a dimension with OR; glob matching and signal resolution are
outside schema validation. In particular, `languages` refers to programming-language
identifiers, not the human locales under review. These selections could exclude
locale files unless a router supplies the declared language and signal matches.

The tier 0 identifiers represent the baseline categories named in #564. Tier 1
is an illustrative placement for enhanced customer-CI pseudo-localization and RTL
evidence; the issue does not specify which enhanced tier holds each, and tier 2 is
empty here. Identifiers are labels, not installed tools or proof that checks ran.
The issue refers to the unavailable §6A table, so this example cannot establish
that its tier mapping matches that table.

The severity rules, values, budget, weight, preset and versioned references are
illustrative assumptions, not approved policy or resolved definitions. The Boolean
`fusion.eligible` expresses general eligibility with per-agent attribution; V1 has
no field for the conditional policy. LocaleGuard can qualify for fusion only on
low-risk changes where it is optional. The existing [specialist eligibility check](specialist-eligibility.md)
checks those conditions for the whole group; runtime enforcement is separate.
Schema validity does not establish reference resolution, registration, runtime
behavior, evidence strength, or conformance to the original specification.
