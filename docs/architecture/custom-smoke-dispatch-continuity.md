# Custom smoke dispatch continuity

`runCustomWorkflowSmoke` in `packages/core/src/custom-workflow-smoke.ts` captures
`input.handler` and `input.fixture` once at the start of each invocation, alongside
`tenant`, `approval`, and `identity`. Previously, the runner copied `documentBytes`
and `ledger` once but reread `input.handler` and `input.fixture` on every ready
node iteration across `await` boundaries.

## Behavior

- Both references are read once before approval, digest, schema, specialist-pin, and
  ledger replay validation run.
- Each ready node calls `handler.call(input, structuredClone(node), fixture)`, which
  preserves callback receiver semantics (`this === input`) without rereading
  `input.handler` or `input.fixture`.
- The generic `fixture` reference is intentionally not cloned, so mutable fixtures
  (including fixtures holding functions or non-cloneable state) remain usable within
  the run while staying pinned to the reference selected at run start.
- Reusing the same input holder object for another tenant while an earlier run waits
  does not redirect the in-flight fresh or resumed run's remaining nodes, does not
  repeat prior ledger records, and keeps a failing sibling isolated under its
  original handler and fixture.
- All existing approval-scope, SHA-256 content digest, schema, identity, publisher,
  required-specialist, and completion-ledger checks remain unchanged and reject
  before any handler call.

## Verification

`packages/core/test/custom-smoke-dispatch-continuity.test.ts` covers:

- Fresh runs where the shared input holder is mutated for another tenant while
  `start` awaits.
- Resumed runs with partial ledgers where prior records must not repeat.
- Failing-sibling isolation when the input holder is swapped while `alpha` awaits.
- Callback receiver semantics (`this === input`) and uncloned mutable fixtures across
  awaits.
- Single-read getter assertions for `input.handler` and `input.fixture`.
- Retention of approval, digest, and ledger checks prior to handler invocation.

## Limits

This change only hardens the internal, offline `runCustomWorkflowSmoke` helper. It
does not add production execution, durable run-start writers, Temporal replay,
authenticated tenant approval issuance/revocation, or policy/role checks (see #454
and #461). Callers remain responsible for isolating any shared mutable state inside
a fixture or handler receiver and for coordinating concurrent executions. Full
monorepo `pnpm test` / `pnpm verify` was not run in the 3 GB memory-limited local
environment; CI runs the full suite on the pull request.
