# AccessFirst normalized Playwright JUnit adapter

`assessAccessFirstPlaywrightJunit` is an offline adapter for bounded, already
normalized Playwright keyboard and focus test inventories. It accepts at most 200
reports and 2,000 cases and associations. Each report carries an installation,
repository and immutable head scope; the finding and every report must exactly
match the supplied scope. Stale or foreign scope rejects the evaluation.

The adapter does not infer a finding from test names, paths, JUnit failure text,
or report claims. The caller supplies associations separately, keyed by report ID
and case index, with an independently verified rule and target. A report ID,
report/case identity and association must each be unique for a case to be used.
Only verified failed or passed cases are forwarded; skipped cases and ambiguous
or unlinked identities are ignored. Failure text is discarded and never appears
in returned card or summary messages.

The caller is trusted to authenticate the reports, establish their normalized
outcomes and current-head provenance, and verify each association's rule and
target. The `verified` marker records that caller attestation; it does not
authenticate the caller. The adapter performs no XML parsing, upload, browser
execution, report discovery or live GitHub access.

Eligible failed cases are passed to core `evaluateAccessFirstCi`, which retains
its evidence ceilings: only matching tier 1 test evidence can raise keyboard,
focus or contrast findings to `test_reproduced`; semantics and ARIA findings
remain capped, and stronger existing evidence is preserved. Passing, skipped,
unmatched and ambiguous cases do not raise a finding. `complete` describes the
caller-provided collection: an empty complete inventory reports no Playwright CI
evidence, while an empty incomplete inventory reports unknown availability. It
does not claim that all customer CI sources were searched.
