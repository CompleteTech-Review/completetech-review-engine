# Offline mock agent pin

The normalized offline mock path is opt-in. An operator using the trusted global
catalog registrar must provision an actual replacement-contract V1 manifest for
`mock-reviewer` version `1.0.0`, and explicitly configure its catalog UUID and
canonical checksum as `MockAgentPin`. The document must accurately describe the
operator-approved offline contract, including its required rubric, preset,
workflow and budget fields. The helper neither invents these references nor
registers a document. No pin means no normalized mock execution capability.
The checked tenant runtime does not need catalog grants; the separately trusted
registry capability supplies and validates the catalog document.

The helper verifies the pin and full document checksum, and compares the V1
key, version, name, disciplines, path applicability, severity map and budget
weight to the actual legacy mock definition. Its caller must supply the actual
`MOCK_AGENT` used by execution, from trusted code, not a request claim. It also
checks the complete legacy definition, including evidence levels. The V1
manifest is a catalog contract for this explicitly configured offline mapping;
its other declared references and budgets are not evidence that the legacy mock
executed them. This does not claim an external scanner, live provider, sandbox,
or execution of V1 workflows.

Bind in a checked tenant transaction using verified tenant and run identifiers,
abort on every error, and commit before running the mock. The existing binding
helper locks the run, serializes duplicate binds and retains the catalog identity.
The caller owns status transitions and receipt atomicity. Receipt replay calls
`verify` with the retained run-agent ID and expected terminal status; it reads
and locks the tenant/run/manifest tuple and never creates a missing binding.
Absent, changed, or mismatched pins and definitions fail closed. A binding is
not by itself proof of execution: the caller must record actual execution and
observations and enforce its own replay and concurrency policy.

## Catalog observer

`openMockAgentCatalog` is the narrow loader for an offline operator. Supply the
same tenant PostgreSQL connection URL and schema as the checked tenant database,
and separate observer username and password. The reader derives its connection
from that URL, replacing credentials only. It accepts a local Unix socket only
when the tenant URL contains one socket `host` and one `port`; ambiguous endpoint
or credential parameters are rejected. SSL options are retained. Do not provide a
second independent catalog endpoint.

Provision a separate LOGIN role with USAGE on the target schema and SELECT on
`agent_manifests`. The reader checks effective privileges on every checkout,
including those inherited from PUBLIC: it rejects role membership, elevated
attributes, ownership, database CREATE or TEMP, access to other user schemas,
relations or sequences, write privileges on the catalog, and EXECUTE on user
functions in accessible schemas. PostgreSQL defaults may therefore require an administrator to revoke
PUBLIC privileges and explicitly grant required privileges to other roles. Never
solve this by granting the tenant runtime catalog access. The reader validates
the V1 row and its canonical checksum, limits connection and statement time, and
destroys an active connection on cancellation or timeout. Always close it after
use. Its database role check is a guard against accidental excess privilege, not
a substitute for trusted operator provisioning or the explicit manifest pin.
