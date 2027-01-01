# Helm pod volume read-only intent review

`reviewHelmPodVolumeReadonlyFit` inspects caller-normalized rendered pod templates
and reports a mount only when its PVC volume declaration explicitly sets
`sourceReadOnly: true` and that consumer explicitly sets `readOnly: false`.
Omitted values remain omitted in the input and do not count as an explicit
request. The check covers regular and init containers, and reports each
qualifying consumer with the owning resource, container, mount path, volume
name, and source coordinates for both declarations.

Volume names are resolved within their own template. Identical names in another
template cannot satisfy or conflict with a reference. Duplicate declarations
produce a diagnostic and suppress a finding for that ambiguous name. Unknown
mount references produce a separate diagnostic. Findings and diagnostics are
sorted deterministically, inputs are not mutated, and input/output bounds are
enforced by `HELM_POD_VOLUME_READONLY_FIT_LIMITS`.

This reports contradictory declarations only. It does not infer effective file
system permissions, resolve runtime mounts, inspect a PVC or storage class,
contact a cluster, or invoke Helm. Incomplete and failed renders return an
inconclusive result without findings. The evidence ceiling is `static_tool`.
