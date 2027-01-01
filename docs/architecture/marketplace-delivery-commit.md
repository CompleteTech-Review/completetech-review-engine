# Atomic Marketplace delivery commit

`commitMarketplaceDelivery` composes the pure entitlement projector with an
injected `MarketplaceAtomicStore`. Its caller must independently verify the
delivery and establish the exact tenant, billing account and subscription scope.
The normalized observation's subscription must match that scope. The component
does not authenticate raw webhook data or discover attribution.

For each attempt, the coordinator reads one scoped snapshot, checks the delivery
ID's immutable normalized claim, projects against that snapshot, and asks the
store to commit the resulting entitlement state and delivery claim together at
the observed revision. Reusing an ID with a different action, subscription,
scope, effective time, plan or change ID is rejected. An identical stored claim
returns replay without another operation. Revision conflicts cause a fresh read
and full reprojection, up to the configured bounded retry count. Invalid state
transitions fail before commit.

The store must provide a durable, atomic compare-and-set for the exact scope.
State and delivery identity must become visible together, and concurrent commits
at one revision must allow at most one winner. Delivery claims are immutable;
the store must reject a conflicting claim even if callers race. A read after a
lost acknowledgement must expose a successful prior commit so redelivery returns
replay. A commit that fails before persistence must leave both state and claim
unchanged. These guarantees are requirements of the injected adapter, not
properties proven by this offline local test store.

The worker module has no database adapter, migration, Marketplace endpoint, plan
catalog, purchase effect or live webhook wiring. Tests use only the repository's
synthetic normalized fixture and an in-memory store. Durable transaction
semantics and upstream attribution remain unverified until an adapter is
implemented and reviewed.
