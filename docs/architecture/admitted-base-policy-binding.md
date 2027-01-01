# Base policy for an admitted review

`resolveAdmittedBasePolicy` in [the worker](../../apps/worker/src/admitted-base-policy.ts)
is an opt-in operation for CTR-REQ-023 (#346 and #347). The existing
[review instructions loader](../../apps/worker/src/review-instructions.ts) still
accepts only `schemaVersion` and `customInstructions`. No execution path calls the
new operation automatically.

## Inputs and trust

Trusted server code supplies a key with `tenantId`, `runId` and `expectedHeadSha`,
an [admitted capture reader](admitted-capture-reader.md), a store from
`openReviewConfigStore`, an authorized [base config client](base-config-reader.md)
for the installation and repository, the complete inherited policy layers and
an optional abort signal. The caller owns the ports and must authorize the tenant
and run independently. The operation copies the key and parses the inherited
layers before its first read. Only the captured file supplies the repository layer.

## Acquisition and replay

1. Check the capture hash and match its document and binding to the requested
   review run, head, pull request, installation and repository. Match the store
   inspection to the same repository, snapshot and base commit. Only the store
   supplies the captured base branch. Missing branch provenance fails closed.
2. For an unbound run, call [resolveBasePolicy](resolve-base-policy.md) after
   inspection releases its transaction. It reads `.github/multi-agent-review.yml`
   at the base commit, verifies the source and Git blob, parses strict YAML and
   rejects a policy that weakens inherited constraints. The head file and diff
   never supply settings.
3. Reread the capture and compare it with the saved copy. For a new binding, pass
   the parsed file and verified blob SHA to the store with the captured scope.
   The store checks current admission and scope under the run lock. A concurrent
   binding must match the scope, blob and parsed file exactly. An already bound
   run skips both the GitHub read and the write, even if verification fails.
4. Check the stored configuration ID, blob SHA and SHA-256 digest of the
   schema-parsed JSON serialized with `JSON.stringify`, as used by the store.
   Resolve the stored file against this call's inherited layers and check its
   canonical serialization. The result contains `configId`, `digest`, source
   `binding`, `configuration` and effective `policy`. The repository layer version
   is the Git blob SHA. The digest covers only the parsed file. A change to
   inherited constraints can change the effective policy or prevent replay.

All failures surface as `Admitted base policy unavailable`. Cancellation during
acquisition prevents binding. Cancellation during a write can leave a committed
binding, so retry through inspection. Capture reads are point-in-time checks.
The operation relies on the store's [immutable provenance](base-config-run-binding.md)
and cannot reconstruct the original YAML bytes from a replayed configuration.

## Offline evidence and limits

Run `pnpm --filter @ctr/worker test test/admitted-base-policy.test.ts --maxWorkers=1`.
The test uses local ports, the real YAML and policy resolvers, the routing floor
and a specialist handler with a synthetic review callback. A head edit removes
the base-required specialist, which still receives the admitted head for review.
Other cases cover conflicting writers, changed capture, cancellation and stricter
constraints on replay.

The fixtures establish no live GitHub access, PostgreSQL locking or tenant isolation,
hosted CI result, model execution or production enforcement. The owner still needs
to confirm the trusted admission and tenant authorization boundary. Production
integration must supply authorized inherited layers and establish freshness before
using the result. No schema or persisted effective policy changes here. To roll
back, remove the opt-in operation and retain existing configuration bindings.
