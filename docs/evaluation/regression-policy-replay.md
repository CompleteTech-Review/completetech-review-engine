# Regression policy replay

`regression-policy-replay.test.ts` feeds the same deterministic, independently
identified recorded receipt pairs into `receiptRegressionReport` and
`evaluateManifestRegressionMatrix`. Each pair has matching case identity,
expectations and clean classification. The matrix additionally receives a candidate
manifest inventory, passing conformance results and bindings for both canonical
receipt digests, agent releases and candidate provenance.

The version 1 policy compares absolute precision decline using receipt true and false
positive counts. Its maximum decline is inclusive. The replay uses a decline exactly
at `0.10`, one just beyond it (`0.11`), and a precision improvement. Replaying the
unchanged evidence with tolerances `0.10` and `0.12` must produce respectively
`passed/regressed/passed` and `passed/passed/passed` for both APIs. This verifies
individual outcomes as well as each aggregate: the receipt report regresses when any
pair regresses, and the matrix passes only when every required entry passes.

The policy applies only to comparable completed receipts with equal corpus and
configuration digests and matching runner versions. Undefined precision produces
`not_comparable`, which withholds an overall pass. The comparator also returns
`not_comparable` for a runner version mismatch. The matrix first validates recorded
receipts against the supported runner contract, so an unsupported runner version
fails matrix evidence validation before a comparison entry is produced. The manifest
matrix also has an independent conformance rule: failed conformance yields
`conformance_failed` and fails the matrix even if its receipt precision comparison
would pass. Precision policy cannot override missing or invalid bindings, failed
conformance, or incomparable evidence.

These replay fixtures are deterministic and offline. They document and test policy
behavior; they do not choose a production tolerance, authenticate receipt origin,
configure CI, or establish a required check. Those decisions and integrations remain
open to the project owner.
