# ICU select branch binding replay v1

The six fixed observations in `fixtures/evaluation/icu-branch-binding-corpus-v1/`
exercise `compareIcuBranchArguments` using decoded argument trees. The seeded and
kind-swap revisions label each finding independently by selector path, target
branch, argument name and kind. The seeded case keeps the global argument name
and kind inventory unchanged while swapping branch-local bindings. Corrected and
independent clean revisions include harmless argument ordering changes and
repeated occurrences. Labels are literal fixture data, not generated from helper
output. Each revision has a stable case ID.

Replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-branch-binding-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches complete diagnostics one to one. The four labeled findings
produce 4 true positives, 0 false positives and 0 misses: local precision is
4/4 = 1 and local recall is 4/4 = 1. Perturbing a target branch label yields 1
true positive, 1 false positive and 1 miss (precision and recall 0.5), proving
that branch identity matters. The syntax-unavailable and unsupported-syntax
cases are asserted separately and excluded from finding totals; there are 2
unscored cases. The report contains diagnostic metadata only and the test checks
that raw message text is absent.

This small synthetic replay measures only the decoded select-branch helper. It
does not evaluate rich text, plural offsets, full LocaleGuard quality, live
translations or production behavior. These local scores establish no quality
floor and change no CI policy. Companion evaluation data, owner-set floors and
the regression gate remain open for their owners; this corpus makes no claim
about those decisions.
