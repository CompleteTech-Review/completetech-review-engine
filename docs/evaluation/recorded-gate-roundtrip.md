# Recorded manifest gate roundtrip

`packages/evaluation/test/recorded-gate-roundtrip.test.ts` follows real recorded scoring into `evaluateManifestRegressionMatrix`. It creates baseline and candidate receipts with `runRecordedEvaluation`, using the same synthetic corpus, recorded configuration, runtime provenance, and expected findings. The matrix independently binds manifest revisions `manifest-1` and `manifest-2`; both receipts use agent release `1`, which keeps their recorded configuration identical while the candidate manifest provenance digest changes.

## Fixture and checks

- **Passing pair**: distinct run IDs contain the same clean and expected blocker recordings. The matrix accepts the pair under a test-only maximum precision decline of `0.01`.
- **Regressed pair**: the candidate recording adds an `eval(input)` finding to the clean case. Real replay scoring records the extra false positives, and the matrix reports a regression.
- **Head evidence**: changing a recording's head digest causes recording validation to reject it before the local store's `begin` method is called.
- **Coverage and conformance**: omitting the required pair fails the matrix, and a failed candidate conformance result is reported as `conformance_failed`.
- **Local store double**: only the evaluation store boundary is replaced. The receipts are built from the real `runRecordedEvaluation` finish payloads, with canonical result ordering and evidence digests.

## Scope

The fixture uses synthetic source snippets and the local mock review pipeline. It does not execute provider models, access GitHub, or test PostgreSQL persistence, manifest authentication, CI configuration, launch thresholds, or storage implementations. The local store double establishes the recorded scoring-to-matrix handoff only; its output is not evidence of a live evaluation or production gate decision.
