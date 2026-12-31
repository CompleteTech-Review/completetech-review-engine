# Discipline PR denominator parity replay

`packages/evaluation/test/discipline-pr-denominator-parity.test.ts` replays one
hand-labelled recorded cohort through `disciplineCostByPr` and
`disciplineFirstReview`, using each report's existing input shape. The cohort
contains two cases on `org/alpha#17`, the same PR number on `org/beta`, an
overlapping `api`/`web` assignment in the first-review input, and a second
version of the `review` preset. Each report receives its own existing input
shape. Cost assignments use that report's one-discipline-per-case contract;
first-review assignments exercise overlapping membership. The replay verifies
that repository and complete preset version remain part of group identity.

The expected ledger totals are calculated directly from the fixture's supplied
observations: `api` preset v1 is 350 micros across two PRs (average 175), and
`api` preset v2 is 400 micros across one PR. First publication durations are independently the published timestamp
minus that case's admission timestamp: 60 ms is earliest for alpha PR 17, 30 ms
for beta PR 17, and 110 ms for alpha PR 17 in preset v2. Cost remains in ledger
micros; first-review duration remains in milliseconds.

The replay also removes a mapping, a cost observation, and a publication in
separate variants. In the cost input, removing a mapping also removes that
case's observation because the existing cost evidence validator rejects
orphan observations; the missing mapping is independently checked in the
first-review input. It increments the cost mapped-case gap and first-review
missing mapping/unresolved evidence. Removing only a cost observation increments
the observed-case gap and makes complete cost unavailable. Removing only a
publication leaves cost coverage intact and marks the mapped first-review case
pending while retaining the other case's earliest verified publication.
Reversed run, assignment, mapping, observation, admission, and publication order
must produce the same corresponding reports.

Run locally from the repository root with:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/discipline-pr-denominator-parity.test.ts --maxWorkers=1
```

This is synthetic offline evidence for attribution and denominator behavior. It
does not establish actual billing records, live GitHub publication delivery, a
production baseline, or a quality target. Inputs remain caller-trusted and
tenant-isolated under the existing helper contracts.
