# pgBackRest fixed objective replay v1

The versioned synthetic corpus at
`packages/evidence/test/fixtures/evaluation/pgbackrest-objective-corpus-v1/corpus.json`
replays `compareBackupRetention` over caller-normalized before and after
configurations. Each expected transition is authored independently and bound to
case ID, transition kind, stanza, repository, retention kind, normalized objective,
and both assessment statuses. The scorer consumes labels one at a time, so duplicate
observations cannot satisfy a single expected label twice.

The cases cover new and persistent shortfalls, recovered coverage, newly unknown
coverage caused by conflicting declarations or incomplete inventory, full-count
retention, equivalent week/day/hour durations, a fixed objective mismatch that must
reject, and a shortfall moving between repositories. The repository migration case
expects recovery at `repo1` and a newly unmet objective at `repo2`; repository identity
is part of the scoring key. An equivalent duration control has no transition.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/pgbackrest-objective-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and measured results

Labels are matched one to one by the complete transition key. Precision is
`TP / (TP + FP)` and recall is `TP / (TP + FN)`, with explicit precision and recall
denominators; zero denominators produce `null`.

- All labeled transitions: 8 TP, 0 FP, 0 FN; precision `1` (`8/8`), recall `1` (`8/8`).
- Newly unknown transitions: 3 TP, 0 FP, 0 FN; precision `1` (`3/3`), recall `1` (`3/3`).
- Known shortfall and recovery transitions: 5 TP, 0 FP, 0 FN; precision `1` (`5/5`), recall `1` (`5/5`).

The replay perturbs a repository and objective label together; that produces one false
positive and one false negative, demonstrating that both scope migration and an
incorrect objective are detected. The fixed objective mismatch is checked for the
helper's `invalid normalized input` rejection.

## Scope and limitations

This measures local helper behavior over synthetic normalized declarations only. It
makes no claim about backup execution, recoverability, restore success, RPO/RTO,
GitHub integration, or specialist model quality. It does not change agent floors or
CI gates and does not access external repositories or infrastructure.
