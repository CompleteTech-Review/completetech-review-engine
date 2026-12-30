# Synchronize transaction inputs

`SynchronizeRecoveryCoordinator` snapshots each observation or timer, including
the nested observation that identifies a timer, before it asks the injected store
to begin a transaction. The transaction scope and decision therefore stay bound to
the tenant, repository, pull request, head, order and deadline supplied when the
call was made, even if the caller changes its objects while the store is waiting.
The observation's quiet period and the release clock are captured as scalar values
at the same boundary.

The coordinator also detaches state before handing it to `putState`, and returns
copies of resulting states and observations. Mutating an input or returned value
cannot mutate state retained by the store. Implementations of the store still need
to serialize transactions by scope and atomically persist state and run intents;
these in-memory checks establish the coordinator's input and aliasing boundary,
not durability of a concrete store.
