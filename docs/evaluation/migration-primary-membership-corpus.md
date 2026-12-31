# Migration primary key membership corpus v1

`fixtures/evaluation/migration-primary-membership-corpus-v1/corpus.json` is an
offline fictional corpus for `compareMigrationPrimaryKeyDelta`. Its eight cases
use fixed base and head revision IDs. They include seeded composite-key member
loss and member substitution under a same-named table in another schema, a
corrected revision, independent clean revisions, a removed key on a retained
table, and unresolved and conflicting declarations. The cases establish exact
schema and table identity and compare sorted key membership, so key constraint
renames and member ordering do not count as changes. The comparator reads only
caller-normalized declarations; it executes no SQL and makes no index performance
assumptions.

The replay in `packages/evidence/test/migration-primary-key-delta.test.ts` requires
the exact case set and fixed revision references. Expected diagnostic identities
are independently labeled and matched one to one, including diagnostic kind,
schema, table, and old/new membership where applicable. Source attribution is
checked on each emitted diagnostic. A perturbed table label is rejected. The
measured cases yield 3 true positives, 0 false positives, and 0 false negatives:
local precision is 3/3 = 1.00 and recall is 3/3 = 1.00. The two cases with
unresolved identity or conflicting declarations remain inconclusive and are
reported separately as unscored.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/migration-primary-key-delta.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These results measure this small offline corpus against the existing helper. They
do not establish live migration parsing or per-agent quality. Quality floors and
CI policy remain unchanged; any floor or gate decision stays with the project
owner.
