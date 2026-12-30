# Tool pack non-SARIF format roundtrips

`packages/evidence/test/runtime.test.ts` exercises each non-SARIF normalizer
declared by `schemas/tool-pack.v1.schema.json` through both
`runToolPackReport` and the actual `createEvidenceRuntime`. Recording executors
return synthetic JUnit, LCOV, Cobertura, ESLint JSON and Vitest JSON bytes; the
test checks the exact format and version sent to the executor, the admitted
snapshot and stored tool-pack receipt, then downloads and verifies each
normalized report and its source digest. Changed-file attribution is checked
for reports that contain locations or coverage lines.

Malformed JUnit output reaches the runtime but is rejected before metadata
reservation or key/object activity. An ESLint declaration paired with the
Vitest JSON normalizer is rejected by the runner before executor invocation.
The test also reads the schema's normalizer enum and asserts that the exercised
set equals its complete non-SARIF list.

This is offline evidence using synthetic reports, in-memory metadata and object
ports, a recording executor, and a unit-only key service. It proves the local
runner-to-runtime mapping and encrypted storage/download path for these report
shapes. It does not invoke real tools or establish live sandbox, producer,
database, object-store, or deployment behavior.
