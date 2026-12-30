# Resolve base policy (M4 offline acceptance helper)

`apps/worker/src/resolve-base-policy.ts` provides a standalone worker helper,
`resolveBasePolicy`, for the policy-inheritance part of the M4 exit gate (#749,
`CTR-E01-F08-T05`, CTR-REQ-023).

## Contract

`resolveBasePolicy` accepts:

- A trusted `InstallationBinding` (`app`, `installationId`, `repositoryId`, `owner`, `repo`)
- Pinned `baseBranch` and 40-character lowercase hex `baseSha`
- `inheritedLayers` (`readonly PolicyLayer[]`) supplied by the caller
- A `BaseConfigClient` reader (`Pick<BaseConfigClient, 'read'>`)
- An optional `AbortSignal`

It validates the input binding and pinned base identity before invoking
`client.read({ baseBranch, baseSha }, signal)`. After the read returns, it verifies:

- The signal has not been aborted
- `source.app`, `installationId`, `repositoryId`, `owner`, and `repo` match the trusted binding
- `source.baseBranch` and `source.baseSha` match the pinned base request
- `source.path` is exactly `.github/multi-agent-review.yml`
- `source.blobSha` is a valid 40-character lowercase hex SHA-1 matching the Git blob hash of `source.content` (UTF-8, well-formed, at most 512 KiB)

It then parses `source.content` with `parseRepositoryPolicyYaml` and calls
`resolveRepositoryPolicy(configuration, source.blobSha, layers)` so the observed Git blob
SHA is recorded as the `repository` layer version for provenance. It returns a frozen
object containing `{ binding, configuration, policy }`.

## Failure behavior

Every validation, source mismatch, integrity mismatch, YAML parsing error, reader error,
and `PolicyTighteningError` is rejected without falling back to `DEFAULT_POLICY`.

## Scope and boundaries

- The existing instructions-only admission profile in `apps/worker/src/review-instructions.ts` is unchanged.
- No network calls are made by `resolveBasePolicy` or its tests; callers supply the `BaseConfigClient` reader.
- This helper does not cover the Tech Writer approval binding or sandbox read-back evidence required to close the full M4 exit gate (#749).
