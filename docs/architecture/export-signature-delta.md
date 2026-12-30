# Offline export signature delta

`diffExportSignatures` compares caller-normalized observations for two complete
package snapshots. An observation is identified by package name, entry point,
export name, and namespace, matching the identity used by
[`diffPublicExports`](./public-export-delta.md). It includes an explicit
positional parameter inventory and declaration path, line, and column.

The comparator emits `required-parameter-added` only when both observations are
value exports with one resolved call signature and both inventories establish
their minimum required arity. A supported inventory has required parameters
followed by zero or more optional parameters. A trailing optional addition does
not increase minimum arity. Rest parameters, non-trailing optional layouts,
unresolved re-exports, and overload sets are inconclusive. Type-only exports do
not describe callable value signatures and are ignored. New, removed, or renamed
exports do not match and produce no signature diagnostic.

Identical repeated observations are collapsed; conflicting observations for the
same normalized identity are rejected. Diagnostics are sorted by package,
entry point, and export name, carry the after declaration location, and use the
`static_tool` evidence level. Input arrays and names are bounded and malformed
records are rejected with a generic error.

This is a static compatibility observation, not a semantic version recommendation.
The caller is responsible for authenticating extraction and binding complete
inventories to the intended revisions. This component does not parse TypeScript,
resolve re-exports, inspect declarations, or establish that a function's
behavior is otherwise compatible.
