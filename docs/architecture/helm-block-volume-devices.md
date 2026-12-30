# Offline Helm block volume device checks

`validateHelmBlockVolumeDevices` checks caller-decoded Kubernetes documents from
an offline Helm render. It inspects `volumeDevices` on regular and init
containers for the supported Pod, Deployment, ReplicaSet, DaemonSet, StatefulSet,
Job and CronJob shapes. A device name must resolve to a volume in that pod
specification; StatefulSet claim template names are included in that identity.

For a volume backed by a named PersistentVolumeClaim, an explicitly declared
`spec.volumeMode: Filesystem` produces a `filesystem-claim-used-as-device`
finding. Explicit `Block` claims are accepted. Missing mode information,
including claims rendered elsewhere or claims resolved only at runtime, produces
`claim-mode-unknown`; the checker does not infer a default. It also diagnoses a
repeated device path and use of one volume as both a device and mount in the same
container.

Failed and incomplete render data yields only the corresponding render
diagnostic. Findings and diagnostics retain chart, render, template path,
document index, resource and container locations and are capped at
`static_tool`. Traversal and output are bounded, and arbitrary manifest fields
are not copied. The checker does not validate ordinary mounts, resolve live PVCs,
read files, invoke Helm or contact a cluster. Ephemeral containers and custom
resource kinds are outside its supported subset.
