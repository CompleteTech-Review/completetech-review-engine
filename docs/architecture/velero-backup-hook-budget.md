# Velero backup hook timeout budgets

`reviewVeleroBackupHookBudget` compares caller-normalized Velero hook timeout declarations with a caller-provided time allowance for each exact workload target. It is an internal offline helper in `@ctr/evidence`.

## Input assumptions and outcomes

- A target is identified by `(clusterId, revision, namespace, workloadId)` and has one nonnegative safe-integer `allowanceSeconds`. The caller is responsible for matching that identity and allowance to the workload being reviewed.
- A hook contributes only when it has the exact target identity, is marked `explicit-match`, and is declared `sequential`. Parallel hooks and hooks outside a listed target are not included. An `unknown` selection on a matching workload is reported as uncertainty.
- Known sequential pre and post timeout values are summed independently and then combined for comparison. Missing durations and unknown selection make the assessment `unknown`, while known totals remain available. Otherwise equality is `within-allowance`; a greater total is a `possible-overrun`.
- Hook IDs are opaque bounded identifiers. No hook command or credential is an input or output. Safe integer validation and checked additions prevent invalid or imprecise totals; inputs are bounded to 1,000 targets and hooks.
- Results sort deterministically and carry `model_inferred` evidence attributed to the caller-supplied normalized declarations for that exact workload target.

## Evidence and limits

The comparison describes declared timeout budgets only. It does not establish that hooks execute sequentially in a live cluster, that a backup ran, or that any hook actually timed out. It makes no cluster calls, does not inspect commands or credentials, and does not authenticate identities or source declarations. An owner or trusted integration must provide and verify normalized input and any runtime evidence.
