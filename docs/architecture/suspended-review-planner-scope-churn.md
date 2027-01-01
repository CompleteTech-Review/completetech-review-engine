# Suspended Review and Planner scope churn

`packages/db/test/suspended-review-planner-scope-churn.test.ts` uses the owned
disposable PostgreSQL lifecycle fixture with the real installation control,
commit snapshot admission and review execution stores. The fixture is enabled by
`CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`; it starts a private disposable
PostgreSQL cluster and does not use a deployed database or GitHub.

The test admits and reserves two distinct Review runs while Review is active, and
successfully executes one as a positive control. It then suspends Review and
changes Planner access on one repository by removing it and restoring it. Replaying
Planner's original add delivery returns its historical receipt without changing
the current Planner revision. After each change, Review admission is denied before
its capture callback, and execution of the previously admitted runs is denied
before their execution callbacks. The test checks both applications' repository
bindings, current lifecycle revisions and states, receipt counts, execution
evidence and usage events. No denied attempt creates a capture or execution
receipt or usage event; the one execution evidence row is the positive control.

The observed boundary is that repository scope updates and delivery replay for
Planner do not clear Review's suspended installation state or restore its Review
repository binding. The evidence is limited to these offline fixture flags and
does not establish live GitHub behavior, deployed role provisioning or policy for
cancelling work that was already in flight when suspension occurred.
