# Definition of Done

<!-- ctr-key: CTR-E01-F06-T03 -->
<!-- Applies to every pull request. Mirrored in .github/PULL_REQUEST_TEMPLATE.md. -->

A change is Done when all of the following are true. A reviewer may not waive a
correctness, security or test item; style nits are follow-ups, not blockers.

## Acceptance

- [ ] Every acceptance criterion in the linked issue is checked and backed by
      evidence (a command, a test, a log, a screenshot or a link).
- [ ] The implementation matches the issue's scope; any behaviour change beyond it
      is split into a linked follow-up.
- [ ] The linked issue uses a closing keyword (`Closes #N`) and carries the
      `ctr-key`.

## Code and tests

- [ ] The change follows the repository's structure, naming and style.
- [ ] Tests cover the new behaviour and its error paths; bug fixes include a test
      that failed before the fix.
- [ ] No test, check or lint rule is skipped, weakened or deleted to make the change
      pass.
- [ ] The full local verification passes: format, lint, typecheck, unit tests,
      build and package boundaries (`pnpm verify`).
- [ ] CI is green on the reviewed head SHA.

## Review

- [ ] An independent reviewer who did not write the change reviewed the diff at a
      recorded SHA.
- [ ] All blocking findings are resolved; non-blocking findings have follow-up
      issues.
- [ ] No unresolved review threads and no `do-not-merge`, `blocked` or
      `needs-design` label remains.

## Safety and operations

- [ ] The diff contains no secrets, credentials, customer data or unintended
      binaries.
- [ ] Migrations are backward compatible or have an approved rollout plan.
- [ ] Logs and telemetry do not add prompt or response bodies to third-party
      observability by default.
- [ ] Documentation, changelog and configuration references are updated.
- [ ] Risk and rollback are recorded in the pull request.

## Closure

- [ ] The merge is verified on `main` and the post-merge pipeline is green.
- [ ] The issue is closed with a link to the merge SHA and the evidence.
- [ ] Follow-up issues are filed and linked.
