# Sandbox run isolation contract

`sandbox-run-isolation.test.ts` composes the offline tool pack runner, the sandbox
executor and the egress policy with an owned fake backend. Concurrent invocations
use the same tool identity and separate tenant, run and snapshot bindings. The
executor request assertions check that each acquisition receives only its own
snapshot identity and content hash, read-only snapshot access, fresh scratch,
explicit finite CPU, memory, filesystem and time budgets, a report byte limit,
and proxy-only egress. They also check that no credential-shaped fields are
forwarded and that each acquired session is disposed.

The egress assertions check exact-origin policy decisions: an unlisted destination
is denied and audited with the requesting run and policy revision, while an
allowlisted package metadata request is allowed without a denial audit. Resource
failure cases separately represent CPU, memory, filesystem and time exhaustion,
including inert partial report bytes. Each failed run is rejected before ingestion,
its acquired session is disposed, and a concurrent sibling can still complete.
An acquisition failure representing a backend unable to provide proxy-only egress
also fails closed before ingestion.

These are request-construction and orchestration contracts. The owned fake does
not prove that an isolation image actually mounts the snapshot read-only, withholds
host credentials, enforces hard resource ceilings, blocks host access, routes all
network traffic through a proxy, or enforces proxy decisions on every redirect.
Those assertions require integration and adversarial tests against the selected,
pinned microVM or gVisor image and its host controls. No host access or external
traffic is attempted by this suite; all data and destinations are inert examples.
