# Retry jitter completion corpus v1

This versioned fixture evaluates `assessRetryBackoffJitterEnvelopes` from
`@ctr/evidence` against a small independent schedule enumerator. The enumerator
tries every integer delay in each inclusive interval (27 complete schedules
across the nine determinate cases); it does not sample or make probabilistic
claims.

## Coverage

The cases place deadlines below, at, and between the earliest and latest total
completion, and at the latest completion. They include all-fit, some-fit, and
none-fit outcomes, first affected attempts 1, 2, and 3, equality at the
deadline, a final attempt whose duration alone crosses the deadline, and one
attempt with no retries. A deliberately unsafe total is kept outside
enumeration, and an interval with a missing bound must remain unknown.

The fixture's complete expected labels are hand-authored. The replay test
compares status and first affected attempt with the enumerator, checks the
assessor output against the fixture, and scores complete identities one to one.
It also corrupts the scoring input once by removing a label and once by adding
an extra label to verify that misses and false positives are detected.

## Local results and limits

The local replay reports precision and recall separately over the nine
determinate cases. The unsafe arithmetic and missing interval cases are
reported separately as unavailable and do not enter either denominator. These
results describe only this small synthetic corpus and do not establish an
external quality floor or change an external evaluation gate. They do not
establish runtime retry behavior.

Run from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/jitter-completion-corpus.test.ts --maxWorkers=1
```
