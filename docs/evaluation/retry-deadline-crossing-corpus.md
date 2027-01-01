# Retry deadline crossing corpus v1

The synthetic fixture at
`packages/evidence/test/fixtures/evaluation/retry-deadline-crossing-corpus-v1/corpus.json`
replays `compareRetryDeadlineRegressions` over normalized policy pairs. Expected
labels are authored in the fixture independently of detector results and bind each
case to the exact repository, operation ID, and source path. This keeps same-named
operations in different services distinct.

The eight cases cover a deadline shrinking from 70 ms to 59 ms while the envelope
stays 70 ms; attempts increasing from three to four under an unchanged 94 ms deadline
(with envelope 70 ms to 95 ms); equality at 70 ms; two schedules already over budget
(95 ms against 80 ms, followed by 75 ms); a repair from a 95 ms envelope to 70 ms
against an unchanged 80 ms deadline; same-named operations in separate services; and
an unavailable retry delay bound. The repair is represented by the comparator's
`existingOverruns` classification because its before snapshot was already over
budget, even though its after snapshot fits.

All totals are hand-calculated from per-attempt time plus each retry delay. For
example, three attempts with two 5 ms delays and 20 ms per attempt total
`3 × 20 + 2 × 5 = 70 ms`; four attempts with three such delays total
`4 × 20 + 3 × 5 = 95 ms`. Equality fits because the deadline check is strict `>`.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-deadline-crossing-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Measured results

The replay produced 2 true positives, 0 false positives, and 0 false negatives for
newly crossed deadlines. Precision is `2/2 = 1` (TP / (TP + FP)); recall is
`2/2 = 1` (TP / (TP + FN)). The denominators are two observed regression labels and
two independently authored regression labels. Three clean controls produced no
regressions, two policies already over budget remained separately classified as
`existingOverruns` (including the repair), and one unavailable timing case was
reported as unassessable and excluded from regression scoring.

The replay perturbs one expected path identity. This yields 1 TP, 1 FP, and 1 FN,
with precision `1/2` and recall `1/2`, demonstrating that an extra result and a missed
label are both counted. Matching consumes observations one to one within each case.

## Scope and evidence ceiling

These are offline synthetic checks of caller-normalized retry envelopes. They do not
establish source provenance or runtime retry behavior, exercise fault injection, or
validate an operational service. The result remains `static_tool` evidence. This
corpus does not change production code, the companion evaluation repository, model
quality floors, or CI gates; live behavior and any owner-set quality floor remain
unproven and for their respective owners.
