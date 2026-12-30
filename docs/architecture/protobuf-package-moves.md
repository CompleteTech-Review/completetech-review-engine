# Offline protobuf package moves

`diffProtobufPackageMoves` compares caller-normalized `ProtobufInventory`
snapshots for source-level protobuf message package changes when the caller
explicitly associates declarations across revisions.

## Identity and package metadata

Identity is the exact fully qualified message name, including nested message
segments such as `acme.v1.Order.LineItem`. Duplicate short names in different
packages remain distinct.

Callers must supply `beforePackages` and `afterPackages` with an explicit
`packageName` for every message in the corresponding inventory (`""` denotes
the unnamed root package). Non-empty package names must be a dot-terminated
prefix of `fullName`. Because package boundaries are supplied rather than
inferred by splitting `fullName`, nested message names are never mistaken for
package segments.

## Associations and outcomes

Associations must be strictly one-to-one: repeating a `beforeFullName` or an
`afterFullName` (one-to-many, many-to-one, or exact duplicate mappings) is
rejected with `invalid normalized input`. The helper never infers a package
move from matching field lists or short names.

- `package-moved`: an explicitly associated pair whose `packageName` changed.
  Source locations are preserved when supplied. Every `package-moved`
  diagnostic sets `wireCompatibilityClaim: 'none'` so no unsupported wire
  compatibility claim is made.
- `unchanged`: an associated pair with the exact same `fullName` and package.
- `samePackageRenames`: an associated pair whose `packageName` is unchanged
  while its local message path changed (for example, a reparented nested
  message in the same package).
- `removed-message`: an unassociated `before` message that is absent by exact
  name from a `complete` `after` inventory. Unrelated new messages in `after`
  are ignored.
- `unresolved-association`: an association referencing a declaration missing
  from `before`, `after`, or both. Marks the result `inconclusive`.
- `incomplete-message`, `inventory-incomplete`, `inventory-unknown`: flag
  incomplete declarations or inventories and mark the result `inconclusive`
  and affected associations `uncertain: true`.

Output ordering is deterministic across input order: inventory notices,
`incomplete-message` diagnostics sorted by side and full name, association
diagnostics sorted by `(beforeFullName, afterFullName)`, then
`removed-message` diagnostics sorted by `fullName`.

## Limits and boundaries

Input validation reuses `diffProtobufFields` limits (at most 1,000 messages
and 10,000 total fields per inventory), plus at most 1,000 package records per
side and 1,000 associations. Malformed input throws `invalid normalized input`.

This helper is internal to `@ctr/evidence` (not exported from package barrels)
and runs entirely offline with no file reads or external tool execution. Its
`static_tool` evidence level is a ceiling for normalized offline data. Callers
must authenticate and bind inventories, package metadata, and associations to
the intended revisions.
