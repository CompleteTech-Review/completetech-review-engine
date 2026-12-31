# Base policy source snapshot

`apps/worker/src/resolve-base-policy.ts` captures a single snapshot of both the
caller-supplied `InstallationBinding` and the `BaseConfigSource` returned by
`client.read({ baseBranch, baseSha }, signal)`.

## Why

Previously, `resolveBasePolicy`:

- Read `binding.app`, `binding.installationId`, `binding.repositoryId`, `binding.owner`,
  and `binding.repo` during validation and again when constructing `trustedBinding`.
- Read `source.content` separately during type validation, Git blob SHA verification,
  and YAML parsing.
- Read `source.blobSha` separately during type validation, SHA format validation, blob
  integrity comparison, policy resolution, and when constructing the returned binding.

If an object accessor or concurrent mutator changed those fields between reads, the
verified bytes could differ from the parsed YAML, or the recorded `blobSha` provenance
could differ from the verified blob digest.

## Contract

1. Before calling `client.read`, capture `app`, `installationId`, `repositoryId`,
   `owner`, and `repo` from `binding` once, validate the captured values, and freeze
   `trustedBinding` from that snapshot.
2. After `await client.read({ baseBranch, baseSha }, signal)` settles, re-check
   `!signal?.aborted` before reading any property of `source`.
3. Capture `app`, `installationId`, `repositoryId`, `owner`, `repo`, `baseBranch`,
   `baseSha`, `path`, `blobSha`, and `content` from `source` once into local variables.
4. Perform all identity checks, blob SHA verification, YAML parsing
   (`parseRepositoryPolicyYaml`), policy resolution (`resolveRepositoryPolicy`), and
   returned `binding` construction exclusively from those captured values.

## Boundaries

- Inherited policy floors (`PolicyTighteningError`), restricted YAML decoding, and
  fail-closed error handling are unchanged.
- Tenant authority, persistence, and worker activation are unchanged.
- The existing instructions-only admission profile in
  `apps/worker/src/review-instructions.ts` is unchanged.
- Regression tests in `apps/worker/test/base-policy-source-snapshot.test.ts` run offline
  using getter-backed fakes, mismatched content/blob pairs, cancellation cases, and
  ordinary responses.
