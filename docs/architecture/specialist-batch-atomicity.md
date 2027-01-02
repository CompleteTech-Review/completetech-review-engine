# Specialist batch atomicity

`packages/model-registry/test/specialist-batch-atomicity.test.ts` exercises
whole-response rejection through `executeSpecialistStage` and the real
`RegistryRuntime` using an owned synthetic `ProviderAdapter` and an in-memory
`ModelRegistryStore`.

## Scenarios covered

Each violating response contains a valid first finding and a second finding that
passes the registry's declarative `structuredOutput` transport envelope (and even
`FindingSchema.safeParse`) while violating one stage contract rule independently:

- mismatched `headSha` (valid 40-character hex that differs from the bound head),
- mismatched `agentId` (differs from the bound manifest key),
- non-`model_inferred` `evidenceLevel` (`static_tool`),
- non-`open` `status` (`resolved`), and
- duplicate finding `id` (same `id` as the first finding, distinct `fingerprint`).

For each case, the test confirms:

- the admitted transport envelope accepts the batch before stage validation runs,
- the adapter is invoked once (no repair retry),
- `executeSpecialistStage` returns `{ status: 'failed', decision: 'incomplete' }`
  with no `findings`, no `usage`, and no sentinel provider text, and
- a valid sibling executed immediately afterward on the same `RegistryRuntime`,
  store, and shared context prefix completes with its exact findings and usage.

Two disagreement tests cover a synthetic adapter whose `response.output` disagrees
with its serialized `response.text`:

- When `response.output` holds only a valid finding but `response.text` includes a
  stage-violating second finding, `RegistryRuntime` parses `response.text` and the
  stage rejects the whole batch as incomplete with no partial findings or provider
  text. A valid sibling on the same runtime and context still completes.
- When `response.output` holds a violating finding but `response.text` is valid,
  `RegistryRuntime` parses `response.text` and the stage completes with the exact
  parsed findings and usage, ignoring the adapter's `output`.

## Unchanged policy and limits

This change adds only offline unit tests and documentation. It does not alter raw
text or streaming policy, retry behavior, provider activation, publication, or
`executeSpecialistStage` / `RegistryRuntime` implementation code.

These checks use synthetic in-memory dependencies only. They do not establish
live provider conformance, production authorization or quota handling, database or
worker integration, or universal semantic-schema coverage for plain-text and
streaming routes. Issues #321 and #789 remain open for those decisions and
integrations.
