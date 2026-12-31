# Workflow policy capture

`POST /workflow-versions/validate` copies the trusted tenant policy into
endpoint-owned values before producing policy diagnostics. It reads the tenant
identity, required gate types, per-node cost ceilings, and optional pinned model
inventory once, then validates and evaluates only those captured values. Arrays
must be dense, nested pins must be valid and unique, and unreadable or malformed
data leaves the policy unavailable. A missing model inventory remains distinct
from a present, complete empty inventory.

This boundary prevents later changes to reader-owned objects or accessor results
from changing required-gate, model-revision, or cost-ceiling diagnostics. Reader
failures, wrong-tenant snapshots, and invalid policy continue through the
existing unavailable diagnostics. Authorization and audit behavior are
unchanged; this diagnostic endpoint does not activate workflows or make policy
decisions.
