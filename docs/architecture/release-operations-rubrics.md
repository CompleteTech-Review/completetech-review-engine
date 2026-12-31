# Release operations rubric contracts

`packages/model-registry/src/rubrics/release-operations.ts` collects offline contracts for the existing SignalWatch, ReleaseGuard and RecoveryGuard prompts. Each key is an agent ID; its rubric reference matches the corresponding specialist schema, its suffix reuses the established core prompt, and its `fields` value declares the discipline-specific wire fields. Its parser validates complete rows with the existing strict core domain schema.

| Agent         | Additional field  | Finding kinds                                                       |
| ------------- | ----------------- | ------------------------------------------------------------------- |
| SignalWatch   | `signal`          | `missing-telemetry`, `untraceable-error`, `inadequate-alert`        |
| ReleaseGuard  | `affectedSurface` | `breaking-change`, `versioning-error`, `rollout-risk`               |
| RecoveryGuard | `recoveryTarget`  | `unrecoverable-backup`, `rpo-rto-gap`, `missing-recovery-procedure` |

All model rows must retain their originating `agentId`, `open` status and `model_inferred` evidence. A discipline's parser rejects other agents, exchanged extra fields, unknown properties, whitespace-only targets and promoted evidence. Thus a model cannot claim a verified restore or produce a free-text decision through this contract.

The tests compile each declarative wire schema through `checkProviderRequest` and round-trip synthetic findings for every supported kind, including an untraceable error, a breaking change and an RPO/RTO objective gap. The Unicode context fixture remains the exact first provider message. This module is an internal contract map only: shared stage registration, provider activation and deterministic policy are unchanged. Provider integration, cache behavior, live evidence and original-spec verification remain outside this offline change.
