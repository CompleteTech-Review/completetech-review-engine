# Backup exclusion loss corpus v1

`packages/evidence/test/fixtures/evaluation/backup-exclusion-loss-corpus-v1/corpus.json`
contains fictional before and after restic job inventories. Expected labels were
written independently of `reviewBackupExclusionCoverage`. The replay compares
required `(hostId, path)` identities, so identical paths on different hosts remain
independent and sibling names such as `/srv/data-wal` do not match
`/srv/data/wal` by string prefix.

The corpus covers an alternate job being disabled while the general job has a
literal exclusion, a second host retaining alternate coverage, an already absent
source, incomplete after inventory, an unresolved exclusion pattern, and restored
alternate coverage. Only a complete `covered` to `excluded` transition is labeled
newly excluded. Paths absent in both complete inventories are labeled separately.
Incomplete or unresolved evidence is reported separately and is not counted as a
clean result or included in precision and recall. Coverage remains
`model_inferred`: this replay reads no files, executes no backups, and makes no
claim about snapshots, recovery, or a recovery drill.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/backup-exclusion-loss-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Measured replay

The supported labels are matched one to one by `(caseId, kind, hostId, path)`. The
replay records 2 true positives, 0 false positives, and 0 false negatives:
precision is `2 / (2 + 0) = 1` and recall is `2 / (2 + 0) = 1`. The precision and
recall denominators are both 2. One complete control has no transition labels. Two
source transitions are unavailable: partial inventory changes covered to unknown,
and an unresolved pattern changes unknown to covered after alternate coverage is
restored. Those cases do not enter the score. Perturbing the expected path yields
1 false positive and 1 false negative, with precision and recall both 0 on
one-observation denominators.

These counts describe this small local helper replay only. They are not agent
quality estimates or model floors; production code, the companion repository,
model quality floors, and CI gates are unchanged.
