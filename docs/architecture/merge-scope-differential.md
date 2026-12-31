# Merge-scope differential tests

`packages/review/test/merge-scope-differential.test.ts` checks that `createMergeGroupScopedExecution` dispatches only the agents whose dependency paths intersect the changed path set. Rather than calling `planMergeGroupReview` or `planIncrementalReview` to compute expected IDs, the suite derives expectations with a local set-intersection oracle over `change.path` and optional `change.previousPath`.

## Coverage

- Exhaustive subsets over three paths: enumerates all 8 (`2^3`) subsets of `pkg-a/index.ts`, `pkg-b/index.ts`, and `pkg-c/index.ts` across five valid change scenarios (unrelated addition, deletion, rename, rename with unrelated addition, and deletion with modification) for both equal and differing tree SHAs.
- Multiple agents sharing one path: combines all 8 subset agents with extra agents sharing `pkg-a/index.ts` and a rename-target agent on `moved/index.ts`, verifying each intersecting agent is dispatched exactly once at the merge-group head SHA.
- Identical basenames in different directories: every path in the inventory shares the basename `index.ts` across distinct directories (`pkg-a/`, `pkg-b/`, `pkg-c/`, `moved/`, `docs/`), confirming matching is by full path rather than basename.
- Scoped execution isolation: asserts that scoped runs never call `writer.create`, `writer.get`, or `writer.update`, so no copied PR check is written for changed-scope work.
- Equal-tree reuse: when no agent intersects and the PR and merge-group tree SHAs match, the specialist callback is never invoked and the check writer publishes once on the merge-group head SHA.
- Unresolved changed trees: when no agent intersects and the tree SHAs differ, the coordinator returns `{ kind: 'unresolved', headSha, reason: 'tree-or-inputs-differ' }` with zero specialist or writer calls.
- Context changes: when `groupContextDigest` differs from `reviewedContextDigest`, every scenario returns `{ kind: 'full', headSha }` with zero specialist or writer calls regardless of path overlap or tree equality.

## Limits and open verification

- The suite runs entirely offline with a recording specialist callback and an in-memory `CheckRunWriter`; it does not call GitHub APIs, live model providers, or persistent storage.
- Input authentication, trusted merge-group/PR association, full-review execution, finding reconciliation, and check publication for changed trees remain caller and runtime integration responsibilities outside this seam.
- Only a small three-path inventory is exhausted; larger inventories, path normalization edge cases, and concurrent execution are not exhaustively enumerated here.
