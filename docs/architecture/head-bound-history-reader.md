# Head bound result history reader

`readBoundResultHistory` accepts a tenant, repository and pull request binding
that its caller has already authorized, an expected head, the required agents,
a current-head accessor and an injected fixture reader. The fixture reader gets
the exact binding and must return a complete inventory with that same binding.
Partial inventory and binding mismatch return an explicit unavailable result.

The reader checks the current head before the asynchronous history read and
again after it. A changed head makes the result unavailable. Only after these
checks does it pass the snapshot to `projectResultHistory`, which retains old
rows as stale and requires current results for every required agent. A failed
fixture read or invalid projection input also returns unavailable, so an older
successful projection cannot be presented as current after a failed refresh.

This is an offline boundary. The caller remains responsible for authenticating
the tenant and authorizing repository and pull request access. The fixture
reader is injected; there is no persistence or GitHub query here. The current
head accessor and fixture reader are test seams, not live head or inventory
evidence. The reader does not connect storage, GitHub, customer UI, publication
authorization or decision rules. Deployment wiring and live race behavior remain
unproven.
