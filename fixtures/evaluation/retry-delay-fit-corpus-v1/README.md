# Retry delay fit corpus v1

Versioned synthetic evaluation fixtures for `assessRetryAfterBudgets` in
`packages/evidence/src/retry-after-budget.ts`. All inputs are offline,
normalized records; no timers, outbound calls, or retry policies are executed.

## Labels

Each entry in `corpus.json` carries an independently authored `expected` result
and a `determinate` flag:

| `status`    | `determinate` | Meaning                                                                                                          |
| ----------- | ------------- | ---------------------------------------------------------------------------------------------------------------- |
| `fits`      | `true`        | Another attempt fits inside `deadlineMs` after waiting `max(backoffDelayMs, minRetryDelayMs)`.                   |
| `exceeds`   | `true`        | Another attempt finishes past `deadlineMs` (`reason: "deadline-exceeded"`, `excessMs > 0`).                      |
| `exhausted` | `true`        | `attemptsUsed >= totalAttempts` (`reason: "attempts-exhausted"`, `remainingAttempts: 0`).                        |
| `unknown`   | `false`       | Incomplete timing or source evidence (`reason: "missing-evidence"`); reported separately from precision/recall. |

Additional attribution fields checked verbatim:

- `delaySource`: `"min-retry-delay"`, `"backoff"`, or `"tied"` based on which delay dominates.
- `limitingSource`: `"min-retry-delay"`, `"backoff"`, `"backoff-and-min-delay"`, `"deadline"`, or `"attempt-limit"`.
- `source`: `{ repository, revision, path, line }` copied into the output when provided. Each sourced case uses a distinct location.
- `evidenceLevel`: always `"static_tool"` (no live tests or drills are claimed).
- `validatorVersion`: pinned to `"1.0.0"`.

## Cases

- `min-delay-dominates-fits` — declared minimum retry delay exceeds backoff; 50 ms remaining.
- `backoff-dominates-fits` — configured backoff exceeds minimum retry delay; 150 ms remaining.
- `delays-tie-fits` — both delays are equal at 120 ms; 40 ms remaining.
- `exact-deadline-fit` — projected completion equals deadline exactly (`remainingBudgetMs: 0`, `excessMs: 0`).
- `one-ms-short-exceeds` — projected completion misses deadline by 1 ms (`excessMs: 1`).
- `backoff-dominates-exceeds` — configured backoff dominates and misses deadline by 50 ms.
- `attempts-exhausted` — attempts used equals total attempts even with deadline headroom remaining.
- `missing-timing-evidence` — omits `minRetryDelayMs`.
- `missing-deadline-evidence` — omits `deadlineMs`.
- `missing-source-evidence` — omits `source`.

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/retry-delay-fit-corpus.test.ts --maxWorkers=1
```

This command replays `corpus.json` through `assessRetryAfterBudgets`, verifies
exact outputs, source attribution, and arithmetic independently, scores
precision and recall on the determinate cases, reports unknown cases separately,
and demonstrates that a missed positive or spurious result fails the scoring
check.
