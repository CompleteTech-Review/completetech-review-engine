# Optional connection probe HTTP roundtrip

`apps/api/test/connection-probe-runtime.test.ts` composes `buildApp` with the
real `RegistryRuntime.probeForConnectionTest`, an in-memory tenant registry,
synthetic credential resolver, recording authorization/audit ports and a local
mock provider adapter. The fixture has no provider network transport and makes no
claim about live credentials, provider behavior or production authorization.

The successful injected request carries an exact tenant and model revision. The
test checks that the runtime loads that reference, binds the configured endpoint,
passes the synthetic credential to the adapter, and invokes the registered model
alias. The adapter invocation is observed before the passed probe receipt write;
the HTTP response is only `{ "status": "passed" }`.

The failure cases establish these HTTP/runtime boundaries:

| Case                                            | Suppressed work and result                                          |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| Dedicated grant denied                          | No registry read, adapter call or receipt; fixed 403                |
| Audit write rejected                            | No permission-port call or registry work; fixed 503                 |
| Disabled connection                             | No adapter call or receipt; fixed 503                               |
| Registry endpoint differs from approved binding | No adapter call or receipt; fixed 503                               |
| Passed receipt write rejects                    | Adapter can already have run; fixed 503 and no receipt confirmation |

Response and captured log checks exclude synthetic credential, endpoint and
provider-error markers. Receipt persistence failure is necessarily after adapter
invocation, so this test does not imply that remote work can be rolled back. These
tests do not qualify an external endpoint, establish provider terms, provide a
real tenant grant policy or verify deployed database behavior.
