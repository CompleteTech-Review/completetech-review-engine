# Evidence service format matrix

The [operator protocol](../operations/encrypted-evidence.md) supports six report formats. These tests check the service boundary for [#72](https://github.com/CompleteTech-Review/completetech-review-engine/issues/72) under the [replacement contract](../spec/replacement-contract-v1.md). The original specification remains outstanding in #236.

| Selected input | Normalized format | Synthetic assertion                                         |
| -------------- | ----------------- | ----------------------------------------------------------- |
| SARIF 2.1.0    | `sarif-2.1.0`     | Rule, path, severity, source digest and `static_tool` level |
| JUnit          | `junit-xml`       | Failed test on a changed line and test counts               |
| LCOV           | `lcov`            | Changed and covered line counts                             |
| Cobertura      | `cobertura-xml`   | Changed and covered line counts                             |
| ESLint JSON    | `eslint-json`     | Changed-line diagnostic and `caller_claimed` origin         |
| Vitest JSON    | `vitest-json`     | Changed-line failure and `caller_claimed` origin            |

The [service suite](../../packages/evidence/test/service-roundtrip.test.ts) sends each report through the CLI using a test-owned profile and a seeded tenant/run/head in restricted-role PostgreSQL. It verifies the source digest and normalized fields after retrieval. The stored envelope excludes the report and downloaded plaintext, and its digest matches ready metadata. Each case checks that a conditional replacement is refused, identical replay keeps the same object, changed report bytes conflict, the signed HTTP download returns the same normalized bytes for the authorized profile, and different tenant and head profiles cannot retrieve it. A separate test attempts admission with a mismatched tenant/run and with a mismatched head, checks neither creates an object or metadata, then admits the correct binding. Existing expiry, KMS context, corruption, cancellation and uncertain-write cases remain in the suite.

All reports and profiles are synthetic. The SARIF, JUnit and coverage profiles use an operator attestation. The JSON profiles use `caller_claimed`, which yields `model_inferred`. A production caller must independently establish its identity and authority and verify the reported tool execution.

The [Evidence operator contract workflow](../../.github/workflows/evidence-operator.yml) runs PostgreSQL 16 and LocalStack 4.2 with S3, KMS and Secrets Manager. It requires all 12 metadata tests and all 13 service tests to pass, including the named format and admission cases. Without a loopback endpoint, normal package tests skip the service suite and required mode fails. See the operator protocol for the command and safety limits.

Record the exact head and its hosted job result with the acceptance evidence. Production IAM isolation, hosted durability, retention, key rotation, product integration and live execution remain open.
