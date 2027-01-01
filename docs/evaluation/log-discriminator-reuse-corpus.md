# Log discriminator reuse corpus v1

This local synthetic corpus evaluates `compareLogDiscriminatorCollisions` in
`packages/evidence/src/log-discriminator-collisions.ts` against literal labels
kept separately in
`fixtures/evaluation/log-discriminator-reuse-v1/corpus.json`. The six synthetic
PR cases cover:

- `newly-shared-tag-multiple-producers`: three events in the `orders` stream
  sharing `kind: "order.created"`, requiring the complete producer witness set
  (including both locations for `ev-order-created`).
- `duplicate-input-rows`: exact duplicate producer rows in `after.producers`,
  verifying that duplicates do not inflate collision or witness counts.
- `typed-numeric-and-string-tags`: `"42"` (string) and `42` (number) on the
  same stream and discriminator field, which do not collide.
- `identical-literals-unrelated-streams`: identical `kind: "started"` literals
  on `jobs` and `webhooks`, which do not collide.
- `resolved-collision`: a prior collision on `auth` resolved by renaming one
  event's discriminator value.
- `dynamic-discriminator-uncertainty`: an unknown/dynamic discriminator value,
  returning `status: "inconclusive"` with the uncertainty kept visible.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-discriminator-reuse-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Following the local pattern of `access-first-baseline-corpus`, the Vitest
replay checks each case's status, `evidenceCeiling`, version metadata, full
collision witness set, and uncertainties. It scores collisions with 2 true
positives, 0 false positives, 0 misses (precision 1.00, recall 1.00), and
uncertainties with 1 true positive, 0 false positives, 0 misses (precision 1.00,
recall 1.00). Moving one correct collision result from
`newly-shared-tag-multiple-producers` to `resolved-collision` earns no credit
and yields 1 true positive, 1 false positive, 1 miss (precision 0.50, recall
0.50).

This evaluates only bounded, caller-supplied discriminator declarations on six
synthetic PRs. It does not parse source code, validate runtime log output, run
external evaluation corpora, or establish owner-set quality floors or CI
regression gates (see #820).
