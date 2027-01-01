# Tenant isolation for concurrent probe receipts

`packages/model-registry/test/tenant-probe-receipt-isolation.test.ts` exercises
one `RegistryRuntime` with two synthetic tenants that select the same model ID,
model version, and alias. The in-memory registry store keys both selection and
health by tenant plus exact model reference. Each owned mock adapter is selected
through the tenant in `RegistryProviderCallContext` and returns distinct invoke
and stream usage totals.

## Interleavings covered

- Both streams enter; tenant A stays paused while tenant B completes. Before A
  is released, the test inspects B's exact receipt and health writes, confirms A
  remains unknown, and checks that B's authorization handle expired while A's
  still works. It then releases A and checks the corresponding independent
  receipt, usage, tenant identity, and health write.
- One tenant returns malformed structured output while the other is streaming.
  The failure records only that tenant's failed probe with null usage and
  unhealthy health; the survivor later records its own passed receipt and usage.
- One tenant's call is cancelled while both streams are paused. It gets no
  probe or health write and its stream iterator is cleaned up. The other call
  completes normally, then a later probe for the cancelled tenant succeeds,
  showing the cancellation did not poison subsequent calls.

## Limits

All providers, credentials, tenant selections, and writes are synthetic and in
memory. This verifies the runtime's tenant propagation and per-call isolation,
including exact mock receipt and health inputs. It does not establish PostgreSQL
row-level security or transaction isolation, live provider behavior, real
credential isolation, activation decisions, or terms and retention approval.
Provider capabilities and activation defaults are unchanged; tool calls remain
unsupported by the receipt profile.
