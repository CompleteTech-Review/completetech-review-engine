# Admitted incremental comparison to head-bound history projection

[admitted-incremental-history.test.ts](../../apps/worker/test/admitted-incremental-history.test.ts)
exercises the transition from a real `planAdmittedIncrementalComparison` plan to
`projectResultHistory` using a synthetic worker fixture. It builds on
[admitted incremental comparison](admitted-incremental-comparison.md) and
[incremental review planning](incremental-review.md) without adding storage,
changing routing rules, or activating the incremental runner.

## Scenarios covered

- **Planned work completion against the trusted required roster.** The admitted
  capture matches the pinned `previousReviewedSha` through `mergeBaseSha` (even
  when `baseSha` differs). `planAdmittedIncrementalComparison` selects only the
  overlapping agents (`edited-agent` and `prior-blocker`) and schedules the open
  finding outside `src/edited.ts` (`open-outside-edited-file`) at the captured
  head while omitting the closed finding. Simulating only the planned agents
  completing cleanly one by one keeps `projectResultHistory` at `incomplete`
  because `unchanged-agent` and `newly-required` have no current result at the
  head. Earlier projections remain immutable.
- **Open finding verification does not satisfy missing agent work.**
  `plan.verifications` tracks finding IDs independently of `projectResultHistory`,
  which evaluates agent results by `agentId`. Scheduling or completing an open
  finding verification cannot synthesize a current result for an unscheduled or
  newly required agent.
- **Stale rows remain visible without supplying work or vetoing clean results.**
  Prior rows at `previousReviewedSha` stay visible with `stale: true` in input
  order. A stale `blocking` row (`prev-blocker`) does not veto a clean
  `non_blocking` conclusion once the required roster has current clean results
  (including when a late stale `blocking` row arrives afterward), and a stale
  `non_blocking` row (`prev-unchanged-clean`) cannot satisfy a missing required
  agent.
- **Ineligible merge base.** When `mergeBaseSha` differs from
  `previousReviewedSha` (even if `baseSha` matches),
  `planAdmittedIncrementalComparison` returns `{ eligible: false, plan: null }`
  while still returning the checked snapshot. Projecting only prior rows yields
  `incomplete` with every row marked `stale: true`.
- **Reader refusal boundary.** A revoked capture reader rejection throws before
  returning a plan or snapshot.

## Authority assumptions

This fixture is offline and supplies trusted synthetic inputs directly. It
assumes:

1. **Authenticated capture read.** `AdmittedCaptureReader` represents a
   point-in-time authorized read bound to the pinned tenant, run, repository,
   pull request, and head SHA. The fixture mocks that boundary and does not
   prove live authorization, revocation checks, or concurrent-push protection.
2. **Pinned comparison origin and complete inventory.** The caller supplies the
   authoritative `previousReviewedSha`, complete exact-path agent scopes, and
   the full open/closed finding set. Neither `planAdmittedIncrementalComparison`
   nor `projectResultHistory` discovers scopes, computes diffs, or verifies
   completeness.
3. **Trusted required roster and complete PR-scoped history.**
   `projectResultHistory` trusts the supplied `requiredAgents` roster and
   `results` snapshot as complete for the pinned head. It does not establish
   that the supplied head is still current or authorize publishing checks.
4. **No execution or persistence.** Completions are appended in memory only.
   The fixture does not run agents, verify findings, resolve findings, persist
   durable history, or connect to GitHub checks or the dashboard.

## Open work

Real execution, durable append-only result history, live current-head and
authorization revalidation at publication time, and activation of the
incremental runner remain open outside this fixture. Cross-commit line
anchoring and resolved/regressed detection (#356 dependency) and owner
decisions on fallback policy remain unaddressed here.
