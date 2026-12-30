# Offline Helm volume mount path collision check

`checkHelmVolumeMountPathCollisions` scans caller-decoded Helm render documents
for repeated exact `volumeMounts[].mountPath` strings within each ordinary or
init container. It reports all entries at the repeated path, retaining chart,
render revision, template path, document index, workload identity, container
location, volume names, and mount indexes. Paths are compared as declared; the
check does not normalize paths or treat parent and child paths as collisions.

The check is bounded by `HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS`, sorts results
deterministically, and caps its evidence at `static_tool`. Failed or incomplete
render inputs produce a diagnostic and no clean or collision conclusion. It
does not invoke Helm, inspect a cluster, establish that rendering occurred, or
claim that deployment would fail. Volume existence and reference validity are
covered by the separate Helm volume reference check; this check detects path
collisions regardless of whether the referenced volume names resolve.
