# Release entry point module kind comparison

`compareReleaseEntryPointModuleKind` compares the effective module kind of
retained public entry point targets in two package release inventories. It
matches targets by package, subpath, and condition. It reports a kind change
only when both corresponding targets are present in their respective complete
packed file inventories. A path rename with the same effective kind is not a
change; keeping a path while its nearest package scope changes can be a change.

## Inputs and derivation

The caller supplies each snapshot's package name, completeness flag, declared
targets, and packed relative paths. For `.js` targets, it may supply the
effective nearest package type for that exact file as `module` or `commonjs`.
This supports nested package scopes without filesystem access. `.mjs` always
means `module`, and `.cjs` always means `commonjs`. No package type is inferred
for other extensions. Declarations are reported separately and are not treated
as executable module targets.

The check does not resolve export maps or patterns, read `package.json`, walk
package scopes, inspect files, or execute package code. Its `static_tool`
evidence level describes this bounded inventory comparison; it does not mean
that package behavior was tested or that every detected change is breaking.

## Diagnostics

- `kind-change` records the base and head paths and their different effective
  kinds for one retained `(subpath, condition)`.
- `absent-target` records a declared target missing from that side's packed
  inventory. Such a target is not used in a kind comparison.
- `declaration-target` keeps declaration files separate from runtime targets.
- `unknown-scope` marks a packed `.js` target whose caller did not provide an
  effective package type.
- `unresolved-pattern` marks target or snapshot pattern data that was not
  resolved.
- `incomplete-inventory` marks a snapshot that cannot support complete
  comparison.

Unknown scope, unresolved patterns, absent targets, and incomplete inventories
make the result inconclusive. Kind comparisons are suppressed unless both
inventories are complete and both matching targets are packed. Diagnostics are
bounded and returned in deterministic order.
