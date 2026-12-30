# Specialist validated response snapshot

`executeSpecialistStage` previously read `response.output`, `response.output.findings`,
`response.usage`, and token counts multiple times across validation and return
construction. If a runtime or dependency returned an object with changing getters
or a proxied array, later reads could see different values than the ones that
passed the token-limit, finding-count, and schema checks.

The stage now captures one bounded view of the response immediately after
`deps.runtime.invoke` returns:

- `finishReason`, `output`, and `usage` are each read once from `response`.
- `findings` is read once from `output`, and its `length` is read once and checked
  against the existing 1000-finding cap before copying elements into a fresh array.
- `inputTokens` and `outputTokens` are each read once from `usage`, checked against
  `maxInputTokens`, the preflight ceiling, and `maxOutputTokens`, and returned from
  those captured locals.
- `envelope.safeParse` validates only the copied `{ findings: findingsSnapshot }`
  view, and `FindingSchema.safeParse` validates only the parsed envelope output.

The wire schema, registry transport, billing behavior, evidence restrictions
(`model_inferred`, `open`, matching `agentId` and `headSha`), and sanitized
`{ status: 'failed', decision: 'incomplete' }` failures remain unchanged.

## Offline coverage

`packages/model-registry/test/specialist-response-snapshot.test.ts` exercises the
snapshot boundary with injected synthetic dependencies:

- Ordinary valid responses still complete with matching findings and usage.
- Changing getters on `usage`, `inputTokens`, and `outputTokens` are read once, so
  a later read that would substitute over-budget counts is never observed or
  returned.
- Changing getters on `output` and `findings` are read once, so a later read cannot
  swap in a different finding envelope.
- Responses exceeding the 1000-finding cap are rejected, and a proxied findings
  array whose `length` changes on a second read is read only once.
- Preflight ceiling rejection, evidence-level restriction, and sanitized failure
  handling (including throwing getters) do not leak provider text.

## Limits

These checks are offline unit tests with synthetic in-memory dependencies. They do
not cover live provider conformance, real billing reconciliation, authorization or
quota services, or worker/database integration. Those remain tracked separately
under the integrated #789 prerequisites (#320 and #343) and require live/owner
approval outside this change.
