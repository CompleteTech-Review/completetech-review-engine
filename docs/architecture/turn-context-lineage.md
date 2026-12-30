# Workflow turn context lineage

`executeWorkflowModelStep` can opt into lineage verification by receiving stable
parent and child snapshot IDs with injected write and readback ports. The wrapper
encodes the exact context string as UTF-8 and submits a detached copy of those
bytes with the tenant, run, head and parent binding before the synthetic executor
starts. Encodings must contain 1 byte to 4 MiB, matching the database package's
derived context ports.

The wrapper computes SHA-256 over those bytes, checks the writer's child ID and
content hash, then checks readback's child ID, tenant, run, head, parent and hash.
Any write or verification failure prevents executor invocation. Stable IDs allow
an identical replay to reuse the immutable record when the ports implement the
database package's idempotent write and readback contract. Cancellation is passed
to both ports and checked between operations; a cancelled request does not start
the executor. Errors and the model-step outcome contain no context body, hash or
lineage receipt.

This is opt-in offline composition. The caller still owns authorization, durable
retention of encoded bytes and wiring production database ports. No database
dependency, schema change, provider call or retention policy is added here. Local
stand-in tests do not prove live database behavior or commit attribution; the
runtime owner must wire and verify those ports against authorized run records.
