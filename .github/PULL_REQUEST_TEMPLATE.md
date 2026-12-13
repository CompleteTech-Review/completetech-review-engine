<!--
  CompleteTech Review pull request template.
  Keep the linked issue and ctr-key; the Definition of Done mirrors this checklist.
-->

## Summary

<!-- What changes, and why now? Two or three sentences. -->

## Linked work

- Closes #
- ctr-key:
- Requirement / trace:

## Acceptance criteria

<!-- Copy the issue's criteria and check each one with evidence. -->

- [ ]
- [ ]

## Changes

<!-- Group by area. Note anything a reviewer should read first. -->

## Verification

<!-- Exact commands and results. Do not write "tests pass" without the output. -->

```
pnpm verify
```

- [ ] Format check
- [ ] Lint
- [ ] Typecheck
- [ ] Unit tests (new and existing)
- [ ] Build
- [ ] Package boundaries
- [ ] Secret scan of the diff

## Risk and rollback

<!-- Security, data, cost and compatibility impact. How is this reverted? -->

## Definition of Done

- [ ] Every acceptance criterion is checked with evidence
- [ ] A failing test was added for a bug fix, or tests cover the new behaviour
- [ ] No test, check or lint rule was skipped or weakened
- [ ] CI is green on the reviewed SHA
- [ ] Independent review completed at a recorded SHA
- [ ] No blocking findings or unresolved threads
- [ ] No secrets, credentials, customer data or unintended files
- [ ] Migrations are backward compatible or have an approved rollout plan
- [ ] No prompt or response bodies added to third-party observability by default
- [ ] Docs, changelog and configuration references updated
- [ ] Follow-up issues filed for non-blocking findings
- [ ] Merge verified on `main` and the issue closed with the merge SHA and evidence
- [ ] The post-merge pipeline is green

## Screenshots

<!-- Required for customer-facing UI changes; remove otherwise. -->
