# TestPilot cross-file hunk groups

`buildTestpilotCrossFileHunkGroups` is an internal, offline grouping view over `buildTestpilotHunkAttribution`. Its caller supplies repository and head binding, changed files with caller-identified hunks, and independently attributed per-test coverage reports. All repository, head, provenance, format, byte and hunk-overlap checks run through `buildTestpilotHunkAttribution` and its underlying `buildTestpilotLineMap`.

The helper forms connected components of the bipartite graph between path-qualified hunk nodes and test IDs. Each hunk node is tracked by an internal integer index rather than a concatenated string key, so repeated local hunk IDs across different files never collide even when paths or IDs contain colons. Components are discovered with an iterative, bounded breadth-first search over adjacency lists without materializing hunk-to-hunk pairs.

Hunks with at least one directly covering test appear inside `groups`, sorted deterministically by first member `(path, start, end, id)`. Each group exposes sorted `filePaths`, sorted `testIds`, `crossFile`, and sorted `members`. Each member distinguishes `directTestIds` (reported as covering that hunk) from `transitiveTestIds` (other tests in the same connected component). Hunks with zero covering tests are kept visibly separate in `unsupportedHunks`.

Explicit bounds guard offline work and memory:

- `MAX_HUNK_GROUP_HUNKS` (`100_000`) caps total changed hunks inspected.
- `MAX_HUNK_GROUP_EDGES` (`100_000`) caps direct hunk-to-test edges stored.
- `MAX_HUNK_GROUP_TRAVERSAL_STEPS` (`400_000`) caps BFS node and edge visits.
- `MAX_HUNK_GROUP_TRANSITIVE_ASSOCIATIONS` (`100_000`) caps total emitted transitive member-to-test entries.

Exceeding any bound throws `NormalizationError('size_limit')`. Binding mismatches propagate `TestpilotBindingMismatchError` unchanged.

This helper is contextual coverage grouping only. It does not execute tests, infer test success or failure, recommend skipping tests, raise evidence levels, authenticate caller-supplied identities, or verify report completeness. It remains internal to `@ctr/evidence` and is not exported from the package entrypoint or wired into live execution. Trusted report collection and live GitHub checks remain separate work.
