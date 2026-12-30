# Offline Security intensive preset smoke

The synthetic fixture in `apps/worker/test/fixtures/workflow-security-intensive-v1.json` validates with `WorkflowDocumentSchema` and replays locally through `dispatchWorkflowNode` and `createScannerSpecialistHandlers`. It models the sequence: trigger, route, separate `shared_scanner` nodes for preconstructed Semgrep (`fixture-semgrep`) and CodeQL (`fixture-codeql`) evidence, a `threat-sentinel-deep` specialist stage that depends on both scanners, a dependent `threat-sentinel-verifier` specialist stage, and finish.

The test in `apps/worker/test/security-intensive-preset.test.ts` runs clean and advisory synthetic fixtures in declared order with pinned head binding and verifies that completing `threat-sentinel-deep` prevents duplicate invocation on replay. It also verifies that:

- `threat-sentinel-deep` is not ready when only one scanner has completed.
- A failed scanner (`semgrep`) prevents `threat-sentinel-deep`, `threat-sentinel-verifier`, and `finish` from running.
- A missing verifier agent in the inventory fails `threat-sentinel-verifier` and prevents `finish`.
- A mismatched manifest version in the inventory fails `threat-sentinel-deep` and prevents `threat-sentinel-verifier` and `finish`.

No real scanners, code inspection, provider calls, promoted evidence, or workflow activation occur. Advisory findings are synthetic `model_inferred` outputs and preconstructed scanner outputs are static fixture payloads. The caller supplies trusted in-memory bindings, records, and outputs; the dispatcher does not authenticate callers or provide durable atomic execution.

This synthetic workflow checks sequencing and pinned identity checks only. It does not prove suitability for authentication, secrets, or input-handling reviews, nor does it establish corpus-smoke acceptance. The owner's trust decision for activating the security-intensive preset remains open.
