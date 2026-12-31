# Cargo declared feature removal comparison

`compareCargoOptionalFeatureRemovals` is an internal offline ArchGuard helper. It
compares declared feature keys in bounded, previously decoded Cargo metadata for
workspace packages explicitly matched by caller supplied correspondence. It does
not invoke Cargo, read files, mutate inputs, interpret feature expansion strings,
or infer whether a build succeeds.

Each observation carries a source (`tool`, `synthetic`, `model`, or `unknown`),
a caller trust flag, package feature maps, and workspace member IDs. A feature
map is a mapping from declared feature name to its decoded expansion string list.
The keys are the public selectable declarations compared by the helper. An empty
list still declares a feature; changing list contents alone is not a removal.
Omitting a package feature map means metadata is partial. An explicitly empty
map is complete metadata for a package with no declared features.

Correspondence entries map base and head package IDs to a canonical package ID.
The canonical ID is the identity used in results, so packages with the same name
at different versions remain distinct when callers give them distinct canonical
IDs. Package ID churn is handled only through this explicit mapping. Only
packages that are workspace members on both sides are compared.

A removed key yields a `removals` record with canonical package identity, feature
name, and the two observed package IDs. Invalid or oversized decoded structures
throw a fixed error. Non-tool or untrusted observations, incomplete feature
metadata, ambiguous correspondence, or unmapped workspace members produce an
inconclusive result with no removal records. `static_tool` evidence is returned
only when the observations are trusted tool observations and all relevant
metadata and correspondence are complete.

The helper bounds packages, workspace members, correspondence entries, feature
keys, and expansion lists. It performs no filesystem access or Cargo invocation.
It does not establish snapshot provenance or package correspondence on its own;
those facts come from the trusted caller.
