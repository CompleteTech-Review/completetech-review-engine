# Durable model probe receipts

Migration 0065 stores bounded results of the explicit `ctr-provider-text-json/v1`
probe alongside exact tenant and model versions. The model version references its
immutable connection version. A probe writes its receipt and applies its health
observation in one tenant transaction: a passed profile is healthy and a failed
profile is unhealthy. An older observation still retains its receipt without
replacing newer health; at equal times unhealthy wins over healthy. A failed write
returns an error and rolls back both. Cancellation or admission failure before the
profile is not a recorded failure. Health remains a separate, short-lived admission
condition.

Every invocation creates a new receipt UUID. The store rejects reuse of the same
UUID, including an identical retry, and rolls back any associated health update.
A successful runtime call returns `receiptId` for correlation. An ambiguous commit
must be investigated by reading receipts; do not repeat the operation under a new
ID and assume it is the same invocation. Reads return at most 100 newest receipts
for an exact model version and authorized tenant.

Only profile name, outcome, time and bounded token counts are stored, never prompts,
responses, credentials, provider error messages or usage from a failed run. A
passed result represents the four fixed profile checks (invalid request and
pre-cancellation rejection, structured invocation, and completed stream). A failed
result does not assert which checks completed. Tool calls are unsupported;
live error conditions, cache hits, terms eligibility and retention are unexercised.
The API derives these fixed lists from the versioned profile and outcome.

All receipts say `adapter-invocation` and `unattested` transport provenance. The
runtime cannot distinguish a real vendor connection from an owned transport or a
mock merely from an adapter name. In particular, a non-mock provider ID or receipt
is not live-provider conformance, vendor health, terms approval or evidence of an
independent deployment. Separate trusted evidence is needed to distinguish those
cases. Registry writers are trusted operators; possession of INSERT permission is
not proof that a probe was performed. Do not expose the store as an unauthenticated
API. Grant only SELECT and INSERT on `model_probe_receipts` to the appropriate
restricted tenant service, in addition to the existing health permissions. Apply
these grants during deployment before enabling probe recording; the migration does
not grant them to the service role.

Receipts are append-only, tenant-isolated with forced row security, and guarded
against update, deletion and truncation. The inverse requires the actual owning
migration login, locks the table, checks all tenants with row security disabled and
refuses to discard retained evidence. Run the inverse in one transaction with
writers stopped. A failed inverse must roll back the temporary RLS changes.

This is partial work for #320 and #323. The port still has no tool-call contract,
and a live authorized conformance run and independent evidence are still needed.
It does not settle launch-provider selection or provider terms.

## Anthropic acceptance evidence

`CTR-E06-F03-T02`, refs #323. Anthropic is the first managed vendor under
[ADR-0002](../adr/0002-managed-inference-providers.md). All evidence below uses a
synthetic vendor, key and activation review. It is not a live conformance run.

| Criterion                | Offline evidence                                                                                                                                                                                                                                                                                                                                                                                                             | Still open                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Conformance suite green  | [Adapter tests](../../packages/provider-runtime/test/adapter.test.ts) run the shared port cases and the probe over owned HTTP; [composition tests](../../packages/model-registry/test/anthropic-conformance.test.ts) run the probe through `createAnthropicRegistryRuntime`                                                                                                                                                  | A probe against the real Anthropic API                                           |
| Capability record stored | The composition tests check the record handed to the store and the no-write cases described below. The [operator test](../../packages/model-registry/test/operator-integration.test.ts) reads a passed managed receipt back from PostgreSQL; the [store tests](../../packages/db/test/model-registry.test.ts) cover retention and tenant isolation. Both need PostgreSQL; CI runs the operator test with its own opt-in flag | A receipt from the real API in a deployed registry, with transport evidence kept |

The composition tests show no store call for initial admission denial and
cancellation during a vendor request. A mid-probe revocation can record a failed
receipt. Cancellation during a database commit can leave a receipt stored; follow
the [receipt lookup guidance](#durable-model-probe-receipts) for an ambiguous commit.

Run the offline composition tests after building dependencies:

```bash
pnpm exec turbo run build --filter=@ctr/model-registry... --concurrency=2
pnpm --filter @ctr/model-registry exec vitest run test/anthropic-conformance.test.ts
```

A live run needs, in order: a completed
[Anthropic terms review](../governance/provider-terms/anthropic-api.pending.md);
an owner-provisioned activation review for the exact connection version; a
commercial API key in a mounted file; and the `probe` operator command with
`REGISTRY_PROVIDER_MODE=anthropic`, as described in the
[registry contract](model-registry.md#managed-anthropic-composition). For a
conforming successful run, two potentially billable requests are expected. A faulty
adapter may send all four operations to the vendor, so authorize and budget for all
four adapter operations. A stored receipt still says
`unattested`, so keep separate evidence that the real API was reached.
