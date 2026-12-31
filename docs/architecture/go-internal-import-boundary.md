# Decoded Go internal import boundary

`compareGoInternalImportBoundaries` compares before and after inventories of
decoded Go package import paths. A caller must identify the same module in both
revisions, assert that each listing is complete, and confirm the resolved package
paths that belong to that module. Every listed package must appear in the confirmed
set. The check does not invoke Go, resolve aliases, inspect a filesystem, or infer
module membership.

For each direct import to a confirmed package, every exact path segment named
`internal` contributes a boundary: the path before that segment. The importer must
equal that boundary or be beneath it. A disallowed edge is identified by importer,
target, and boundary. The output retains newly introduced and persistent edges;
duplicate imports do not create duplicate findings. Names such as `internalize` are
ordinary segments, and sibling packages under a boundary are allowed.

An import outside the caller-confirmed same-module package set, an unresolved path,
a package error, mismatched module identities, or an incomplete or malformed
inventory makes the result inconclusive. This includes external dependencies,
because this check does not use them to establish same-module edges. Inputs are
bounded to 1,000 package paths and 10,000 imports per revision.

Results carry the `static_tool` evidence ceiling. That attribution describes the
kind of evidence represented; it does not claim a tool ran or establish provenance.
