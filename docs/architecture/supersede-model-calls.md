# Process-local model-call supersession

`createSupersedeModelCalls` is a worker-local building block. Trusted composition
must authenticate and verify a supersession observation and supply the exact
retired tenant, repository, pull number, run and head. This component does not
establish that an observation is current or authorized, discover stale heads, or
consume transport signals. A newer head, another run, repository or tenant is
independent, even when pull numbers match. Keys are copied on entry.

`execute` registers before invoking the executor and passes an AbortSignal. A
supersession commits the cancellation decision before signaling every registered
call. It refuses subsequent calls for that binding and discards values and errors
from calls that finish after that decision. Calls that already returned an accepted
value cannot be recalled; downstream publication must independently enforce the
current head. A normal failure before supersession propagates to the caller.
`complete` records an ordinary terminal decision only after calls drain; whichever
terminal decision is made first remains in force. Duplicate observations are safe.

`cancelling` means cancellation was requested, not that a provider stopped. After
all registered promises settle, the coordinator invokes its supplied `onDrain`
hook once. `drained` waits for that hook and propagates failure; only a successful
hook changes status to `cancelled`. A call that ignores the signal and never settles
leaves cancellation pending indefinitely. Hook failure also remains pending and
is not retried by this instance; the integrator must reconcile it separately.
Neither a provider's actual usage nor reservation release can be inferred from a
local abort or a drained promise.

Entries and terminal decisions are retained for the life of this coordinator to
reject late registration; process restart loses them, and long-lived instances need
a lifecycle managed by their owner. No durable accounting, ledger release,
cross-process coordination, actual provider integration, or webhook/Temporal
transport is implemented here. Durable first-writer terminal decisions, verified
observations, reconciliation, and reservation settlement must be provided by the
owning integration before claiming end-to-end stale-run cancellation.
