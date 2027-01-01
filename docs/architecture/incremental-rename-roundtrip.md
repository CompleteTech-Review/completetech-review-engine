# Incremental rename round trip

`incremental-rename-roundtrip.test.ts` combines the incremental planner,
`explainIncrementalReview`, and mock anchor reconciliation over three labelled
transitions. The deterministic fixture begins with distinct `eval` findings in
`src/old.ts` and `src/companion.ts`, at similar line positions. The first
transition renames the old-path file to
`src/new.ts`; the middle snapshot also puts a different file at `src/old.ts`;
the final transition removes `src/new.ts` and restores the original content at
`src/old.ts`.

At each transition, the test checks the selected specialist, old and current
path attribution, the complete verification roster for the two open finding
identities, and explicit reconciliation observations at the retained old path.
The old-path finding is absent there after the rename and while the replacement
occupies that path; after the original content returns, caller-asserted resolved
history classifies it as `regressed`. The companion finding remains `unchanged`.
A duplicated prior target is `unknown`, while a unique target at the same path
is `unchanged`. A synthetic verifier response
labelled with the intermediate SHA is rejected when the final SHA is requested,
which prevents the graph's finish node and leaves the verification batch empty.

These are caller-supplied snapshots, path changes, identities, and SHA labels.
The observer is given the old path: it does not follow the rename to the new
path or infer cross-path identity. The separate attribution result shows the
exact old and current path sides for the caller.
The fixtures prove deterministic planner, attribution, anchor observer, and
workflow response checks compose as expected offline. They do not authenticate
Git diffs or ancestry, establish that a caller supplied complete snapshots,
provide durable history, or run GitHub agents or publication. A production
caller still owns those inputs and any lifecycle decisions based on observed
findings.
