# Incremental preset capacity

`packages/review/test/incremental-preset-capacity.test.ts` exercises the pinned
[Incremental smoke graph](../examples/workflow-incremental-v1.json) at the
admission limits enforced by `packages/review/src/incremental-plan.ts`:

- 300 changed files (`changes.length <= 300`)
- 256 agents (`agents.length <= 256`)
- 30,000 total path scopes across all agents (`scopeCount <= 30000`)
- 10,000 previous findings with mixed `open` and `closed` status (`findings.length <= 10000`)

Production limits in `incremental-plan.ts` are unchanged.

## Coverage

- **Deterministic at-limit variations.** The suite generates two fixtures at all
  four limits simultaneously: one matching the final change's current `path` and
  one matching the final change's rename `previousPath` with reversed agent ID
  order and a different open/closed finding cadence.
- **End-of-inventory placement.** The sole matching path sits at the end of the
  change list and at the end of the last agent's path scopes; an `open` finding
  sits at the final index of the findings list.
- **Independent call-set verification.** Expected specialist and verifier calls
  are computed independently of `planIncrementalReview`. The tests verify exact
  request equality, confirm `closed` findings remain excluded from verifier
  calls, and assert every request carries the current `headSha`.
- **Single-bound overflow checks.** Each of the four limits is exceeded
  separately by one (`301` changes, `257` agents, `30,001` scopes, and `10,001`
  findings) while keeping the other three at their maximum. Each case requires
  the `previous-findings` stage to fail, prevents `changed-code-verifier` and
  `finish`, leaves `plan` undefined, and records zero specialist or verifier
  handler calls.
- **No timing gates.** Execution uses in-memory recording handlers and asserts
  correctness and call sets only.

## Offline limits

These tests stay strictly offline and do not run the real corpus, database,
GitHub, Temporal, or model providers. Authoritative changed-range and
unresolved-finding selection (`#356`), full preset integration (`#443`/`#792`),
and the owner decision on which prior findings and context may be reused after a
head change remain open under `#452`.
