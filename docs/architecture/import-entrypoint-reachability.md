# Offline import entrypoint reachability delta

`compareImportEntrypointReachability` accepts two complete normalized direct
import inventories (`base` and `head`) and an independently supplied, non-empty
stable `entrypoints` set. It identifies retained modules that were statically
reachable from at least one declared entry point in `base` but are unreachable
from every declared entry point in `head`.

Module identities follow the same rules and bounds as `import-cycle-delta`:
case-sensitive safe relative identifiers, at most 512 characters, with no empty,
`.` or `..` path segments. Every import target must have a module record in the
same snapshot; unresolved imports are rejected. Every declared entry point must
exist in both `base` and `head`. Each snapshot is limited to 1,000 modules and
10,000 import entries (including duplicates), and `entrypoints` is limited to
1,000 entries (including duplicates). Duplicate module records, missing or
empty entry sets, missing entry points, malformed or sparse arrays, unsafe
names, and oversized inputs fail with the fixed error `invalid normalized input`
without echoing untrusted input. Duplicate edges and duplicate entry points are
collapsed. Inputs are never mutated, and extra fields are ignored.

Traversal starts from all declared entry points in sorted code-unit order and
walks sorted outgoing edges using breadth-first search, handling cycles and self
imports without looping. Only retained modules present in both snapshots that
lost reachability from all declared entry points are reported, ordered by
code-unit order on `module`. Disconnected modules already unreachable in `base`,
newly added modules in `head`, removed modules, and modules still reachable via
an alternate path or another entry point are omitted. Each reported module
includes a deterministic `previousWitness` path from an entry point in `base`
and `firstRemovedEdge`, the first edge along that witness absent from `head`
(including edges whose target module was deleted).

Losing a static import path does not prove a module is dead code; callers must
not label disconnected or newly unreachable modules as dead code without dynamic,
framework, or runtime evidence. The result carries only a validator version and
a `static_tool` evidence ceiling, independent of language parsers, project
execution, or provenance verification. Trusted integration code must separately
authenticate the source, snapshots, completeness, entry set, and tool
execution before assigning evidence. This internal helper has no shared export,
parser, sandbox execution, external tool, manifest change, CI ingestion, UI,
live test, or runtime claim.
