# Offline import entrypoint single dependency

`compareImportEntrypointSingleDependency` compares complete normalized `base`
and `head` snapshots and declared entrypoints. A finding names a retained target
and an intermediate module that was avoidable in base but is unavoidable in
head. The `headWitness` demonstrates a head route; removing the intermediate
disconnects the target. `previousAvoidingWitness` demonstrates a base route
that did not use it. Entry points and targets are never intermediates, and
targets not reachable in head are omitted. An intermediate that was already
unavoidable in base is omitted.

Only `runtime` edges participate. `type-only` edges are validated and counted
against the edge bound, then ignored; parallel edges between the same pair are
collapsed. Inputs allow 1,000 modules, 10,000 edges per snapshot, 1,000 declared
entrypoints and 512-character safe module identifiers. Duplicate module records,
malformed edges, unsafe names, and invalid entrypoint lists fail with the fixed
error `invalid normalized input`. Incomplete snapshots or unresolved modules
return an inconclusive result with no findings.

Traversal is deterministic and cycle-safe. The combined traversal budget is
100,000 node and edge visits; exhausting it returns `work-limit` and discards
all partial findings. The result ceiling is `static_tool`: this helper does not
extract imports, execute code, authenticate inputs, or prove runtime behavior.
Callers must establish that inventories are complete and represent the intended
runtime import semantics.
