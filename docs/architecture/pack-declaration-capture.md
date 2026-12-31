# Tool-pack declaration capture

`runToolPackReport` captures all scalar request, declaration, binding and
snapshot inputs once immediately after the initial abort check, before
validation or changed-files traversal. The captured values are:

- `pack.schemaVersion`, `pack.tools`, and the selected tool declaration
- `toolId`, requested `version`, declared `version`, and declared `normalizer`
- `configurationRef`, `expiresAt`, and the `changedFiles` reference
- `binding.{tenantId, reviewRunId, artifactId, headSha}`
- `snapshot.{tenantId, reviewRunId, headSha, snapshotId, contentHash}`

Validation checks the captured scalars against the existing bounds, string
types, UUID/SHA/hash patterns, snapshot-to-binding equality and JSON tool-ID
restrictions (`eslint-json` only for `eslint`, `vitest-json` only for
`vitest`). The same captured values then feed the format byte limit, the
frozen executor input, the frozen `receipt`, the copied `artifact` binding,
`provenance`, normalizer options and the `ingest` payload.

Because scalar capture finishes before `indexChangedLines` runs, changing
property readers and synchronous mutation of earlier inputs during
changed-files traversal cannot swap the version, normalizer, configuration
reference, binding or snapshot between validation and execution or receipt
construction. Mismatched or invalid selections fail with
`ToolPackRunnerError('invalid')` before either port is called.

Existing input bounds, error categories, abort handling and the data schema
are unchanged. This contract does not change the sandbox executor or storage
layer.
