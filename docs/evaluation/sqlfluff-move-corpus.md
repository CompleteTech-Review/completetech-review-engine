# SQLFluff migration move corpus

`sqlfluff-move-corpus-v1` is a hand-labeled offline replay of
`compareSqlfluffViolationRegressions` with SQLFluff pinned to 3.4.2. Its migration
move case maps an old path and baseline coordinates to a new path, includes two
positions for one rule on a line, retains an extra copy of a moved violation,
checks an unchanged off-diff finding is excluded, and confirms a corrected
baseline violation is absent. A second case combines a failed baseline comparison
with a supported new violation in another file. Missing report coverage and a
wrong pin are rejected independently. No SQL or linter runs.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/sqlfluff-move-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The suite requires the exact case IDs and matches findings one to one by path,
line, position, and code, preserving multiplicity. It scored 2 true positives, 0
false positives, and 0 false negatives: precision is 2/2 = 1 and recall is 2/2 =

1. The unavailable file comparison is recorded separately. A deliberately changed
   position label produces one false positive and one false negative; duplicated
   observations also cannot reuse a label.

These counts describe only this synthetic corpus and existing comparison helper.
They do not establish trusted SQLFluff execution, migration correctness, database
safety, or production quality, and set no quality floor.
