# Observed required work parity

The observed mock path runs the same review twice in the bounded worker sequence: the fixed stage first, then the observed stage. Required tool status must survive both stages and remain part of the consolidated decision. In particular, `fail_open` cannot make a failed, missing, or skipped required tool pass.

`apps/worker/test/observed-required-work-parity.test.ts` exercises the real sequence with a clean source file and matching clean test file. It compares the fixed and observed paths for all three unsuccessful required tool statuses (`failed`, `missing`, `skipped`) under all supported failure modes (`fail_closed`, `fail_open`, `fail_closed_for_mandatory`). Each path must complete execution, preserve the mandatory tool result, retain an effective `fail_closed` mode, return a non-passing check and decision, and report no dry-run writes. The finding list and finding count are asserted empty so an independent source finding cannot account for a failure.

The successful control proves clean source plus a passed required tool yields a successful check in both paths. A separate precedence case adds an unsafe source finding while required work passes; both paths retain the substantive blocker under requested `fail_open`. This keeps execution status distinct from the review decision and verifies that the mandatory-work result, rather than an unrelated finding, explains each non-passing matrix case.

Evidence is from the offline mock pipeline using built workspace packages and actual worker threads. It does not activate a provider, persist results, or contact GitHub. The test uses a 30 second sequence budget per execution and bounded Vitest case deadlines.
