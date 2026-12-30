# RecoveryGuard restic source regression corpus v1

The fictional corpus at
`fixtures/evaluation/restic-source-corpus-v1/corpus.json` evaluates
`reviewResticSourceRegressions` against independently authored expected
observations. Each observation binds host ID, exact required path, regression
kind, base covering job IDs, head job IDs by evidence category, and uncertainty
reasons. Case IDs are checked exactly so omitted, duplicated, or added cases fail
the suite.

## Cases

- `new-exclusion`: a new literal exclusion on an enabled job removes coverage.
- `last-covering-job-disabled`: the only covering job is disabled in the head.
- `alternate-job-preserves-coverage`: another enabled job preserves coverage,
  so no regression is expected.
- `restored-source`: a head job covers the required path, so no regression is
  expected.
- `similar-prefix-other-host`: `/srv/app` on `host-a` is kept separate from
  `/srv/app-data` on `host-b`; only the latter is newly excluded.
- `incomplete-head-inventory`: absent observed head jobs yield uncertainty, not
  a proven absence or loss.

## Scoring

The Vitest case matches observations one to one using the complete label,
including host, exact path, kind, all supporting job identities, and uncertainty
reasons. The fixed proven-loss observations score 3 TP, 0 FP, and 0 FN: precision
`1` (`3/3`) and recall `1` (`3/3`). The incomplete inventory is recorded
separately as one unavailable case with one observed `uncertain` result; it is
excluded from proven-loss precision and recall. The tests perturb host, path,
kind, and job identity to demonstrate that incorrect labels fail, and verify
duplicate observations cannot consume a label twice.

## Scope and limits

This evaluates only fictional, caller-normalized declared restic configuration.
It performs no filesystem traversal and runs no backup command. It makes no
claim about backup execution, snapshots, integrity, recoverability, or restore
success. The corpus does not change companion data, RecoveryGuard quality floors,
or CI policy.

## Run locally

```sh
pnpm --filter @ctr/evidence exec vitest run test/restic-source-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```
