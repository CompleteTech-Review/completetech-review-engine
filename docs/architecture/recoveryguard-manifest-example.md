# RecoveryGuard manifest example

This passive example illustrates the replacement [V1 manifest schema](../../schemas/agent-manifest.v1.schema.json) for [issue #588](https://github.com/CompleteTech-Review/completetech-review-engine/issues/588) (`CTR-E15-F25-T01`). It is not a registered specialist, a runtime configuration, or a reconstruction of the original specification. The [conformance harness](agent-manifest-conformance.md) and [specialist inventory](specialist-inventory.md) now exist; the inventory's [RecoveryGuard declaration](../../schemas/specialists/agent-recovery-guard.v1.json) is distinct from this illustrative example and can be registered by a trusted operator.

```json
{
  "schemaVersion": 1,
  "key": "recoveryguard",
  "name": "RecoveryGuard",
  "version": "0.1.0",
  "scope": "Review disaster recovery and business continuity evidence.",
  "disciplines": ["disaster-recovery", "business-continuity"],
  "applicability": {
    "paths": ["backups/**", "disaster-recovery/**"],
    "languages": [],
    "changeSignals": ["backup-configuration", "recovery-plan"]
  },
  "evidenceByTier": {
    "0": [
      "restic-configuration-review",
      "borg-configuration-review",
      "pgbackrest-configuration-review",
      "velero-configuration-review"
    ],
    "1": ["isolated-restore-drill", "rpo-measurement", "rto-measurement"],
    "2": []
  },
  "rubricRef": { "key": "recoveryguard-rubric", "version": "0.1.0" },
  "interviewRubricRef": { "key": "recoveryguard-interview-rubric", "version": "0.1.0" },
  "severityMap": {
    "missing-backup-configuration": "high",
    "missing-recovery-plan": "medium"
  },
  "budgetWeight": 1,
  "budget": { "maxTurns": 4, "maxInputTokens": 20000, "maxOutputTokens": 4000, "timeoutMs": 60000 },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "recoveryguard-default", "version": "0.1.0" },
  "workflowRef": { "key": "recoveryguard-workflow", "version": "0.1.0" },
  "outputs": ["recovery-findings"]
}
```

## Assumptions and limits

- Paths and change signals are illustrative selectors, not an exhaustive or established applicability policy. The empty language list is an assumption; the schema does not define how selectors combine or how an empty list is interpreted.
- Tier 0 names illustrate baseline configuration review for restic, Borg, pgBackRest and Velero. Tier 1 is an assumed placement for enhanced evidence, including isolated restore drills and recovery point objective (RPO) and recovery time objective (RTO) measurements; the issue does not assign those to a numbered enhanced tier. These names do not implement or run any tool or drill.
- The severity entries, budget values, version, and preset, rubric, workflow and output references are placeholders. Schema validation does not resolve references, establish severity policy, or demonstrate registration, evidence collection, runtime behavior, or conformance to the unavailable original §6A table.
- The issue calls for fusion eligibility on low-risk diffs unless the specialist is mandatory for the change. The schema's single `eligible` boolean cannot express that condition. `true` illustrates the field only and is not an unconditional policy decision; per-agent attribution is shown as required by V1.
