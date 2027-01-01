# Cargo workspace default feature drift

`compareCargoWorkspaceDefaultFeatureDrift` compares two caller-normalized
snapshots for one retained workspace consumer. It reports features reachable
from a dependency's requested `default` feature in the base snapshot that are
not reachable in head. A feature still reached through another active dependency
request or explicit feature request is not reported as lost.

## Input contract

Each snapshot supplies a build profile identifier, exact consumer package ID,
package inventory, workspace member IDs, resolved package IDs, normalized
dependency declarations, and resolved feature edges. A declaration's `alias`
is the normalized name seen by the consumer after applying any rename;
`packageId` is the exact resolved Cargo identity. `defaultFeatures` records
whether that declaration requests the target's `default` feature. `features`
contains its explicit feature requests. Feature edges connect exact
`{ packageId, feature }` references. Callers provide a one-to-one
`canonicalId` correspondence for the consumer and compared dependency packages,
so changed Cargo package IDs and parallel versions remain distinct.

Both snapshots must name the same profile. Every workspace member, consumer,
dependency target, and feature-edge package must be present in the package
inventory and resolved package IDs. Missing resolution, a profile mismatch, or
ambiguous/incomplete identity correspondence yields an inconclusive result with
no findings. Inputs are bounded to 1,000 packages and declarations, 10,000
feature edges, and 256 requested features per declaration. Malformed or
oversized input throws a fixed error.

Lost records include the stable consumer ID, exact base package ID, canonical
package identity, feature name, and a deterministic shortest former activation
path. Paths follow caller-provided resolved feature edges from a base default
request. Edge and declaration ordering does not change the chosen shortest path.

## Limits and evidence

This helper is static and offline: it does not invoke Cargo, parse manifests,
read the filesystem, or infer compiled behavior. It assumes normalized
declarations, resolved feature edges, profile labels, and identity mappings are
accurate. It does not authenticate their source or establish that a build ran.
The evidence ceiling is `static_tool`.
