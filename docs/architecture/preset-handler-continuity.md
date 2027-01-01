# Preset smoke handler continuity

The offline Balanced (`runBalancedWorkflowSmoke`) and Adversarial
(`runAdversarialWorkflowSmoke`) smoke runners already snapshot their input
fixtures before awaiting downstream callbacks, but previously re-read callback
properties from the caller-supplied `handlers` object after each `await`. When
two invocations shared a mutable `handlers` object and callbacks were replaced
between invocations, a paused earlier run invoked the later run's callbacks.

Both runners now capture their callback references after graph/pin validation
and before executing the first step:

- `runBalancedWorkflowSmoke` captures `standard`, `decide`, and `verification`
  and invokes them via `.call(handlers, ...)`.
- `runAdversarialWorkflowSmoke` captures `primary`, `challenger`, and `arbiter`
  and invokes them via `.call(handlers, ...)`.

Using `.call(handlers, ...)` preserves the original receiver (`this === handlers`)
without triggering property getters during rejected graph/pin validation or
altering branch and error contracts.

## Coverage

`packages/review/test/preset-handler-continuity.test.ts` pauses a first
invocation, replaces callbacks on the same `handlers` object for a second
invocation, and resumes in reverse order. It verifies receiver preservation,
forwarded standard results, skipped verification and selected graph digest
(`contentDigest` in Balanced), challenger and arbiter identities, isolated
rejected callbacks, terminal traces, and untouched handler getters on invalid
graphs or mismatched pins.

## Limits

This change only hardens the two offline smoke runners. It does not change
voting, arbitration rules, preset registration, or production dispatch.
The original Product Spec v1.2, real corpus smoke set, durable execution, and
owner decisions for #447 and #795 remain open.
