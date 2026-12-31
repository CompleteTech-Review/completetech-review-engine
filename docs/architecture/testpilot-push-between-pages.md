# TestPilot push during paginated Checks collection

`apps/worker/test/testpilot-push-between-pages.test.ts` combines
`assembleCurrentTestpilotHeadEvidence`, the production head-check inventory
client, a local HTTP transport, per-test LCOV reports and a controlled current
pull request reader. The synthetic transport serves the installation token
exchange and check pages without contacting GitHub.

The first replay starts collection for one head and pauses the second Checks
page after page one has arrived. It advances the pull request to another head,
then releases the old continuation and lets the old coverage report finish. The
post-collection head read withholds the complete old projection: neither its
check inventory or conclusions nor its test IDs are returned. A second
collection on the new head uses the same changed path with different covered
lines, overlapping per-test attribution and a different check conclusion. The
test checks that both page URLs in each collection contain that collection's
pinned SHA and that only the new evidence is returned.

A stable-head replay makes page two fail after a successful first page. Checks
are reported as unavailable, while an empty coverage inventory remains
available with changed lines marked unknown. This distinguishes a failed
inventory continuation from evidence that tests are absent.

The result remains capped at `model_inferred`. These offline fixtures do not
establish live GitHub behavior, source authorization, test execution, report
completeness or an atomic snapshot across GitHub and coverage storage. Callers
remain responsible for authorization and current-head verification at any
later side effect.
