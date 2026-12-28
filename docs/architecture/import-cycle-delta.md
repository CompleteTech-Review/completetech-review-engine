# Offline import cycle delta

`compareImportCycles` accepts two complete normalized directed graphs: each record
names one module and lists its direct imports. Every target must have a record,
including modules without imports; a missing target is rejected, not assumed to
be a leaf. Empty arrays mean a known empty graph. Callers must establish graph
completeness and consistent module identities for the two snapshots; renames and
unresolved external dependencies need normalization before comparison. Names are
case-sensitive safe relative identifiers, at most 512 characters, with no empty,
`.` or `..` path segments. Each snapshot is limited to 1,000 modules and 10,000
import entries, including duplicates. Duplicate module records, malformed input,
and missing modules fail with a fixed error; duplicate edges are collapsed.
Inputs are not modified.

Each cyclic head strongly connected component is reported once, including self
imports. A component is existing if all of its members were mutually reachable
in the same cyclic base component; thus a split can remain existing, while a merge
or expansion is new. A singleton is existing only if its self edge existed in base.
New edges within an already cyclic component do not create a new component. Removed
cycles are omitted. Sorted module names and edges determine stable ordering and a
witness of real head edges; for a new component the witness includes an edge
joining different base components or a newly introduced self edge. Ordinary imports
are not violations, and a cycle is an observation, not an architectural rule or
review decision.

The result carries only a validator version and a `static_tool` evidence ceiling,
not execution provenance or a claim that a tool ran. A trusted integration must
separately authenticate the source, snapshots, graph completeness, tool execution
and matching finding before assigning evidence. The ArchGuard rubric already caps
unsupported findings and separates observations from rules. This internal helper
has no shared export, parser, sandbox execution, external tool, manifest change,
CI ingestion, UI, live test, or runtime claim. The issue's pinned Tier 0 sandbox
baseline and normalized tool integration remain for their owners; the original
specification and owner policy decisions remain unverified.
