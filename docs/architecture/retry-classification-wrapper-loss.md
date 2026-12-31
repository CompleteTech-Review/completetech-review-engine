# Lost retries after error wrapping

`compareRetryClassificationWrapperLoss` compares two complete, caller-normalized
snapshots of one repository at distinct revisions. Each operation has one external
policy with a stable ID, layer and explicit `retryOn` list. The caller identifies
the original leaves by operation, layer and symbolic error ID. Only leaves present
in both snapshots under the same policy ID, layer and retry set are comparable.
Ordering and repeated retry entries have no effect.

For example, a driver timeout can map to a client error that the API wraps as
`Transient`. If the API now wraps it as `Denied`, a policy listing only
`Transient` loses that retry when the external taxonomy classifies `Transient`
as retryable and `Denied` as terminal. Every leaf reaching that changed mapping
gets its own diagnostic. Each includes the leaf, both exposed errors, their kinds
and coordinates, and the first mapping whose target layer or error differs when
walking out from the leaf. This is the head location, or the first removed base
mapping if the head path is a shorter prefix with a classified endpoint.

Only a listed retryable error becoming an unlisted terminal error qualifies.
A rename with the same outcome, a policy edit or a newly retryable error produces
no loss. See [terminal wrapper propagation](retry-terminal-wrapper-propagation.md)
for the separate check on retried terminal causes and
[taxonomy delta](retry-taxonomy-delta.md) for terminal entries on retry lists.

## Evidence and limits

Traversal follows explicit unconditional translations keyed by operation, layer
and exact error ID. Only a sink at the policy layer supplies the exposed
classification. Intermediate names and exception text carry no meaning. A missing
link to that layer, conditional or conflicting mappings, missing attribution,
or a missing, unknown or conflicting external classification gives
`inconclusive`. Revisiting a node gives `cyclic-mapping` for that leaf.
Equivalent records use the earliest source by path then line. Diagnostics are
ordered by operation, leaf layer and error.

Each snapshot allows up to 1,000 records per inventory
and 1,000 total retry entries. Each leaf traverses at most 1,000 edges per
revision and yields at most one diagnostic. The [retry source conventions](retry-policy-validation.md)
limit identifiers to 128 characters and relative paths to 512. Malformed records,
duplicate leaves or policies for an operation, incomplete snapshots and mismatched
source bindings are rejected. Output coordinates contain only repository,
revision, path and line.

The caller must authenticate the revisions and establish inventory completeness,
source binding and deterministic mappings. This internal comparison caps evidence
at `static_tool`. It runs no source extraction, sandbox, retries, drills or live
tests. It does not change package exports, runtime policy, the manifest or UI.
