# RecoveryGuard restic keep-within evaluation v1

`fixtures/evaluation/restic-window-guarantees-v1/corpus.json` contains fictional,
caller-normalized before/after declarations and hand-authored labels. The replay in
`packages/evidence/test/restic-window-guarantees.test.ts` uses the existing
`compareResticRetentionDuration` checker. Repository, host, group, reference point,
change kind, seconds, and source coordinates bind each scored label.

The cases exercise two hosts sharing a group name, two references on one host,
shortening below the minimum while a sibling host improves by the same amount,
removal from a complete inventory, equivalent hours and days at exact minimum
equality, and uncertain calendar, unresolved-grouping, and count-only inputs. The
count-only case has a requirement but no duration declaration; it is indeterminate
because snapshot counts cannot establish a keep-within duration.

## Local replay result

One-to-one matching consumes each expected label once and includes reference point
and source coordinates in the identity. The scored local corpus has 2 true positives,
0 false positives, and 0 false negatives: precision is `2/2 = 1` and recall is
`2/2 = 1`. Three unknown findings (calendar unit, unresolved grouping, and absent
count-only duration declaration) are reported separately and excluded from those
denominators. Moving the expected loss to the sibling reference point produces 0
true positives, 1 false positive, and 1 false negative, for precision and recall of
zero.

## Scope and limits

All repositories, hosts, policies, paths, and source locations are synthetic. The
fixture invokes no restic command and performs no backup or restore. These results
measure only this local deterministic replay; they do not establish production
precision/recall, model performance, recoverability, or a per-agent floor. External
evaluation corpora, live backup evidence, and any owner-approved quality floor or
regression gate remain outside this change.
