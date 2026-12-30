# ResilienceGuard fault-hook results

`assessResilienceGuardFaultHookResults` is an offline projection for bounded,
normalized fault-hook assertions. Each record is already associated with a
tenant, installation, repository, current head, finding, test case, attempt,
expected operation, trusted tier, source and origin. The adapter does not
authenticate a report, execute a hook, inject a fault, or run customer code.

An attempt counts as reproduced only when exactly one setup assertion passed,
the intended hook triggered at the expected operation, the recovery assertion
for that same hook and attempt was evaluated, and exactly one teardown
assertion was verified. A recovery assertion may pass or fail: either result
shows that the intended recovery check ran. A setup failure, disabled or
untriggered hook, operation mismatch, unevaluated recovery check, and missing
or failed teardown receive separate attempt states and cannot promote evidence.
Assertions from different attempts, hooks, operations, scopes, trusted tiers or
sources are never joined.

Complete results can raise evidence only from matching records. Test evidence
raises to `test_reproduced`; runtime evidence raises to `runtime_verified`;
stronger existing evidence is retained. Only the supporting assertion
references are returned. Incomplete snapshots report unknown availability and
cannot promote evidence. Card and summary use the same explicit empty-evidence
message when there is no fully supported attempt.

The caller remains responsible for authorizing the source and verifying
provenance, freshness, completeness and finding correlation. The evaluator
rejects repository and head mismatches. It does not change evidence policy or
publish presentation; wiring trusted CI normalization and the card and summary
into live reviews remains an integration task.
