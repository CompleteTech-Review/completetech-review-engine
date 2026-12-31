# Promtool rule and alert test evidence join

`joinPromtoolRuleTestEvidence` composes `projectPromtoolRuleEvidence` with
`comparePromtoolAlertTestCoverage` for one reviewed revision. It returns the
projected rule-file records once, including their diagnostics, and a row for each
changed alert keyed by its full file, group, and alert identity. Each row points
to its rule file through `diagnosticFile` and reports whether that file was
checked and its file status. A checked file may still contain diagnostics;
`checked` means output was attributed, not that the file was error-free.

Alert rows retain passing firing case IDs, passing no-alert case IDs, failures,
and label mismatches even when the owning rule file has diagnostics or the rule
invocation failed. An alert with an available matching test inventory and no
attributable cases is `untested`. A missing test inventory, missing test rule
file, or revision mismatch is `unavailable`. The join does not copy diagnostic
bodies onto alert rows, so consumers use `diagnosticFile` to read the single
shared file record.

Rule evidence, changed-alert inventory, and available test observations must
refer to the same revision. A revision mismatch preserves the file records and
alert rows but marks their test statuses unavailable. A partial rule-file
inventory remains `incomplete`; each changed alert still shows whether its file
was included and checked. The alert-to-case join is bounded to one million
rule/case comparisons, in addition to the component bounds.

This is an internal pure composition of caller-normalized values. It does not
run Prometheus or promtool, parse rule or test files, authenticate revisions,
verify inventory completeness, or prove that observations are genuine. Its
evidence ceiling is always `static_tool`; trusted callers remain responsible for
execution, normalization, provenance, and revision binding.
