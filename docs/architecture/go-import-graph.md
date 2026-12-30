# Offline Go import cycle adapter

`compareGoImportCycles` adapts two decoded Go package inventories to the internal
`compareImportCycles` graph comparator. Each revision must assert a complete
inventory and provide its own explicit in-scope import paths and known external
dependencies. The adapter creates rows only for in-scope packages. Imports to
known external dependencies are omitted from the internal graph; all other imports
must resolve to an in-scope package.

Missing scoped packages, an incomplete inventory, package errors, duplicate
package identities, duplicate scope or external identities, or an identity listed
in both scope and external dependencies, malformed values, unresolved imports,
or inputs over 1,000 package records or 10,000 imports make the result inconclusive.
The adapter does not infer that a missing record is a
leaf, and does not invoke Go or resolve modules. Records and imports can arrive in
any order; the underlying comparator normalizes ordering and duplicate edges.

Complete results preserve the comparator's deterministic cycle classification
and real-edge witness. Results carry the `static_tool` evidence ceiling only;
they do not claim that a tool ran or establish provenance. This internal module
does not change sandbox execution, expose a package export, or integrate a live
tool. The pinned Tier 0 sandbox baseline and trusted evidence integration remain
open for their owners.
