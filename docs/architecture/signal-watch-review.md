# SignalWatch review contract

The existing SignalWatch manifest declares the five review areas and baseline and optional CI tools. This offline contract corresponds to `signal-watch-review-rubric@0.1.0`. It is an engineering interpretation, not recovered specification wording or an owner decision.

Inspect the changed behavior and available context. Cite the affected signal and location, explain the impact and suggest a concrete remedy. Absence of a signal in incomplete context is not proof that it is absent from the system. Do not claim tools, tests or checks ran without evidence.

- Logs: check meaningful failure events, structured fields and correlation, and avoid exposing sensitive data.
- Metrics: check useful coverage of changed operations and failures, names and labels, and whether measurements reflect their intended behavior.
- Distributed traces: check propagation across changed boundaries and whether errors can be correlated with the relevant operation.
- Health endpoints: check readiness and liveness semantics and whether failures are visible without claiming unobserved dependencies are healthy.
- Alert rules: check conditions, coverage, duration and actionable context against available operational expectations; do not invent thresholds or on-call requirements.

| Actionable output | Finding type        | Maximum evidence level |
| ----------------- | ------------------- | ---------------------- |
| Missing telemetry | `missing-telemetry` | `runtime_verified`     |
| Untraceable error | `untraceable-error` | `runtime_verified`     |
| Inadequate alert  | `inadequate-alert`  | `runtime_verified`     |

These ceilings describe possible support from independently trusted matching evidence, not evidence assignments. Model findings accept only `model_inferred`. Without CI evidence the issue states a ceiling of `static_tool`, and that level requires a matching static tool result. Neither the prompt nor this schema runs a tool or promotes claims in context.

`buildSignalWatchPrompt` places unchanged shared PR context before specialist instructions for a common prefix. The marker check does not authenticate the context: the caller must authorize and bind the artifact to the run and head. The template does not configure or prove provider caching. The strict `SignalWatchFindingSchema` extends the shared finding with type and signal, accepts only open SignalWatch model findings, and rejects extra fields including verdicts and decisions. The deterministic decision policy remains independent of free-text verdicts.

The existing shared stage has a common context prefix and generic model-finding validation, but does not resolve this rubric, invoke this template or validate this extension; its `findings` output identifier also differs from the manifest's `specialist-finding`. The runtime owner must integrate reference resolution and extension validation and reconcile that output contract. Provider cache configuration and live cache evidence remain with the runtime owner. The original specification sections are unavailable for owner verification. Baseline tools, CI ingestion and the evaluation floor belong to separate tasks; no live review was performed.
