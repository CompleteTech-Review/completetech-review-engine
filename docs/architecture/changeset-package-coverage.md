# ReleaseGuard Changesets package coverage

`projectChangesetPackageCoverage` runs the existing normalized public export
comparison for caller supplied before and after entry point inventories, then
projects verified Changesets package declarations onto its `removed-export` and
`lost-value` diagnostics. The package declaration is matched to the exact
`packageName`; findings retain that package, the entry point, export name and
namespace. Multiple removals from one entry point remain separate findings, and
one Changesets declaration covers every removal in that package. Additions and
`unresolved-star` diagnostics pass through unchanged. Output ordering follows the
deterministic export comparison and is independent of declaration input order.

`changesetCoverage` has three values. `declared` means the caller verified a
Changesets package declaration for the affected package. `absent` means the
caller marked discovery complete and no declaration for that package was found.
`unresolved` means discovery was incomplete and no declaration was found; it must
not be read as verified absence. A declaration remains `declared` even when the
overall inventory is incomplete. The inventory is a unique list of normalized
package names; this projection does not parse Changesets files or front matter.
The caller is responsible for authenticating the inventory and accurately
asserting completeness.

All diagnostics carry `static_tool` attribution. This is an offline observation,
not proof that a tool ran, an assessment of compatibility, or a recommendation
for a version bump. The projection does not infer compatibility from a Changesets
entry, select a release type, or run release automation. Public export inventory
completeness and unresolved star limitations remain those described in the
[public export delta](public-export-delta.md). Trusted extraction, snapshot
binding, integration into the ReleaseGuard runner and any release policy remain
caller and owner responsibilities.
