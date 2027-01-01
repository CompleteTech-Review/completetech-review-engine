# Offline release subpath removal

`compareReleaseSubpathRemoval` compares two caller supplied complete package
export inventories. Package name is the trusted identity; a subpath is public
only when an entry has a non-null target. The root key `.` and root shorthand
`./` normalize to the same subpath. A missing public subpath in head produces a
`removed-subpath` diagnostic. A moved target does not count as removal.

An explicit `null` target is treated as blocked and does not make a subpath
public. Wildcard keys, unresolved patterns, and incomplete inventories make the
comparison inconclusive. The comparator does not expand patterns or resolve
conditional exports; it compares the supplied concrete subpath inventory only.
Malformed keys, duplicate normalized identities, unsafe paths, and mismatched
package identities are rejected using the existing entrypoint validator's
bounded input rules. Results have deterministic ordering and use the
`static_tool` evidence ceiling.

This internal `@ctr/evidence` helper does not read a filesystem, resolve
packages, inspect manifests, recommend a release version, or establish that
inventories are complete or bound to the intended revisions. A trusted caller
must provide and authenticate both inventories. Integration with ReleaseGuard,
CI ingestion, shared exports, and release policy remains open.
