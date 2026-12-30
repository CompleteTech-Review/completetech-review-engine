# Offline import boundary delta

`compareImportBoundaries` accepts two complete normalized direct import
inventories (`base` and `head`), each paired with caller-supplied
dependency-cruiser rule violations keyed by `(rule, source, target)`. Each
snapshot must set `complete: true`; incomplete reports are rejected. Every
import target must have a module record in the same snapshot, and every
violation's `source` and `target` must exist with a matching direct import edge
`source -> target` in that snapshot.

Module names follow the same rules and bounds as `import-cycle-delta`: exact
case-sensitive safe relative identifiers, at most 512 characters, with no empty,
`.` or `..` path segments. Rule names are exact case-sensitive identifiers of at
most 128 characters matching `[A-Za-z0-9][A-Za-z0-9_.:-]*`. Each snapshot is
limited to 1,000 modules, 10,000 import entries (including duplicates), and
10,000 violation entries (including duplicates). Duplicate module records,
dangling endpoints, missing edges, incomplete snapshots, malformed or sparse
arrays, and oversized inputs fail with the fixed error
`invalid normalized input` without echoing untrusted input. Inputs are never
mutated, and extra fields on snapshots, modules, or violations are ignored.

Duplicate edges and duplicate `(rule, source, target)` violations are collapsed.
Each unique violation in `head` is reported as `persistent` if the exact same
`(rule, source, target)` key exists in `base`, and `new` otherwise. Removed
violations and old rules replaced by a different rule on the same edge are
omitted from the output. Output ordering is deterministic by code-unit order on
`rule`, then `source`, then `target`, independent of input record, edge, or
violation order.

This helper never infers architectural rules from directory names and never
runs a project configuration or external tool. The result carries only a
validator version and a `static_tool` evidence ceiling, not execution
provenance or a claim that a tool ran. Trusted integration code must separately
authenticate the source, snapshots, completeness, tool execution, and rule
provenance before assigning evidence. This internal helper has no shared export,
parser, sandbox activation, manifest change, CI ingestion, UI, live test, or
runtime claim.
