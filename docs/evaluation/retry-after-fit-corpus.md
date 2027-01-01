# Retry-after fit corpus v1

The six fixed cases in `fixtures/evaluation/retry-after-fit-corpus-v1/corpus.json`
replay caller-normalized millisecond records through `assessRetryAfterBudgets`.
The seeded revision has backoff that fits while the required minimum server delay
pushes projected completion past the deadline. The corrected revision fits again;
independent clean revision `clean-r3` covers backoff dominance, a tied exact fit,
retry exhaustion, and one unavailable duration. Labels are authored in the fixture
and identify outcomes by repository, revision, path, line, and reason.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-after-fit-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused replay measured deadline overruns separately from attempt exhaustion.
Overruns: 1 true positive, 0 extras, 0 misses (precision 1, recall 1). Exhaustion:
1 true positive, 0 extras, 0 misses (precision 1, recall 1). It also checks the
reported delay source and remaining budget for each labeled outcome, and verifies
remaining budget and delay source for the corrected, backoff-dominant, and tied
exact-fit controls. The unavailable duration is unknown with `missing-evidence`
and is reported as one unscored case. Changing the seeded label's reason creates
one extra and one miss, demonstrating identity-sensitive matching.

This is a local deterministic check of normalized inputs only. It uses no actual
timeouts or network requests and does not change retry behavior, companion data,
quality floors, or CI policy. It does not establish live server header parsing,
production behavior, agent quality, or an owner-approved evaluation floor.
