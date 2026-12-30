# Balanced workflow smoke fixture isolation

`runBalancedWorkflowSmoke` keeps a single Balanced smoke run pinned to one
`revision` and one `diff` across the `standard`, `decide` and optional
`verification` handlers.

## Snapshot ownership

Before recording `start` or awaiting any handler, the runner captures the
`revision` and `diff` strings from the caller-supplied `BalancedFixture` into a
private, unexposed snapshot object. The runner owns that snapshot for the
duration of the call; callers retain ownership of their original object and may
mutate it after invoking the runner without affecting later stages.

Each handler call (`standard`, `decide` and `verification`) receives its own
freshly constructed `{ fixture, ... }` input wrapper containing a new
`{ revision, diff }` copy created from the snapshot. Handlers own the input and
fixture object passed to them: mutating or replacing `input.fixture` or
`input.standardResult` inside a handler affects only that handler's view and
cannot alter the snapshot, the recorded `standardResult` string, or the inputs
delivered to subsequent stages.

## Scope and boundaries

This change enforces in-memory fixture snapshot isolation for the synthetic
Balanced smoke runner only. It does not change verifier selection policy,
bypass-path graph rewriting, trace ordering, `contentDigest` calculation, or
production dispatch. Verifier escalation rules and real corpus evaluation
remain separate open decisions.
