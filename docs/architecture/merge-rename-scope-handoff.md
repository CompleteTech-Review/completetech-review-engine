# Merge rename scope handoff

The focused test in `packages/review/test/merge-rename-scope-handoff.test.ts` traces a single file rename from `src/old-scope/handler.ts` to `src/new-scope/handler.ts` across `planMergeGroupReview` and `createMergeGroupScopedExecution`. It uses synthetic SHAs and digests only (`baseSha`, PR head, merge-group head, tree SHA, policy/input digests and context digests) with a recording `CheckRunWriter` and an injected specialist callback. It makes no model, GitHub, or queue calls.

With identical reviewed and merge-group context digests, the test configures four agents: `old-only` (`src/old-scope/handler.ts`), `new-only` (`src/new-scope/handler.ts`), `both-names` (both paths), and `neither` (`docs/unrelated.md`).

- **Rename across disjoint scopes:** Both the planner and executor produce the sorted, deduplicated roster `['both-names', 'new-only', 'old-only']`. Each selected agent receives exactly one specialist callback (3 total) at the merge-group head, `neither` is skipped, and the recording writer receives zero calls because scoped execution does not publish a check.
- **Change outside all scopes:** Replacing the rename with `notes/outside.md` while keeping equal tree SHAs and digests produces `reuse`. The executor invokes zero specialist callbacks, runs the aggregate check lifecycle against the recording writer, and publishes the completed check with `headSha` set to the merge-group head.
- **Context digest drift:** Changing only `groupContextDigest` keeps the rename intact but routes both the planner and executor to `full`. The scoped shortcut is bypassed, zero specialist callbacks run, and the writer receives zero calls.
- **Required renamed-path agent failure:** Throwing from `new-only` leaves `both-names` and `old-only` in `completed`, records `{ agentId: 'new-only', reason: 'failed' }` in `unfinished`, keeps the callback count at 3, and leaves the recording writer untouched with no check reported.

This offline handoff check does not authenticate GitHub webhook deliveries, compute real Git trees or diffs, run specialist models, reconcile scoped results with prior findings, or publish changed-tree checks to GitHub. Those remain live integration responsibilities.
