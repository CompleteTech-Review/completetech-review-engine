# Tool-pack report runner

The v1 tool-pack schema and synthetic declaration already describe tools, exact
versions and normalizer identifiers. The evidence package already provides the
six normalizers and encrypted ingestion. `runToolPackReport` connects these
pieces through an injected execution port. It checks the selected tool and
version against the already validated pack, matches JSON formats to their
supported tool IDs, and sends a successful bounded report to the existing
SARIF, JUnit, coverage or tool JSON ingestion shape. JSON execution origin is
set by this trusted bridge, never by report contents. Changed lines are checked
and copied before execution. A successful return includes a receipt with the
selected tool, version, normalizer, configuration reference and snapshot
binding, alongside the ingestion result. The caller must retain the receipt;
the evidence runtime does not persist it in its encrypted artifact.

The server caller must validate the pack against the v1 schema, authorize the
configuration reference, admit the snapshot and verify that the changed lines
belong to that same snapshot. The runner checks the snapshot and artifact
binding agree on tenant, run and head, but cannot establish their authority.
The configuration reference is an opaque trusted identifier, not executable
instructions. The executor accepts only the selection, configuration reference,
snapshot binding and byte limit; it must resolve these using trusted policy,
enforce isolation and resource limits, and establish that its output came from
that invocation. No caller-supplied command, executable path or environment is
accepted by the port. A successful executor result does not by itself prove a
real tool ran; the synthetic tests use an inert executor.

Unknown or mismatched selections are rejected before execution. Execution
failure, malformed or oversized output, and cancellation before ingestion do
not start ingestion. The executor must enforce the provided limit while
producing the report; checking its returned bytes alone cannot bound allocations
inside the executor. Cancellation is cooperative: both ports must honor the
signal. Ingestion may already have durable effects when cancellation or an error
occurs, and a cancellation after ingestion is not a rollback. Concurrent calls
are independent; immutable artifact conflict and retry behavior are owned by the
evidence runtime. The runner does not persist a failure receipt.

A real sandbox, installation, trusted configuration registry, pack authoring,
continuous authorization and live end-to-end verification remain separate work.
The acceptance criterion that every pack runs through a sandbox is not established
by this injected boundary. The original specification remains unavailable, so
an owner must determine complete tool coverage against it.
