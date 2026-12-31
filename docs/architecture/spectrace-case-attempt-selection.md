# SpecTrace parameterized case attempt selection

`evaluateSpecTraceParameterizedInvariantAttempts` selects caller-attested final
attempt observations before delegating to
`evaluateSpecTraceParameterizedInvariant`. The caller supplies a roster of
stable case IDs and exact normalized JUnit class/name identities, one expected
final attempt for each case, and attempt reports carrying `runId`, `caseId`, and
`attemptId`. Each expected-final record also carries the reviewed `headSha`.

Selection requires exact run, case, and attempt ID matches. For a selected
attempt, only JUnit cases matching the roster case's exact `(classname, name)`
pair are passed to the existing evaluator. Names are not parsed or inferred;
identical names in different classes remain separate. Earlier attempts are
ignored. If the expected final attempt or its matching JUnit case is absent,
the case remains `missing`; a prior failure is never used as a fallback. A
selected skipped result remains skipped.

Multiple observations inside the selected attempt remain visible to the
existing ambiguity rules: repeated same-status observations are `duplicate`,
and differing statuses are `contradictory`. Neither can promote a finding.
The delegated evaluator retains its explanation behavior, scope checks, and
evidence ceiling. A single unambiguous selected failure may promote only under
the existing tier rules.

The normalized input is bounded to 20,000 roster cases, 1,000 attempt report
records, 100,000 normalized test cases across those records, and 100 selected
reports. Expected-final records must cover the roster exactly and bind to the
current head; every attempt report scope must match that same review scope.

This is an offline selection step over normalized reports. It does not run test
commands, inspect CI output files, infer attempt IDs from report names, or
authenticate the caller's run, case, attempt, expected-final, or report
attestations. Trusted caller code remains responsible for those bindings.
