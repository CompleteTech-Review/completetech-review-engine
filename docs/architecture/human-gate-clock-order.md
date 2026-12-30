# Human gate observation clock order

`replayHumanWorkflowGate` checks that observation timestamps within a single
call batch are nondecreasing.

Previously, each step only called `transitionHumanGate`, which rejects times
before the gate's original `startedAt`. An observation could therefore move
backwards relative to an earlier observation in the same batch while still
passing that check (for example, a denied signal at `1050` followed by an
eligible signal at `1049` on a gate started at `1000`).

The replay loop now tracks `lastObservedAt` in memory for the current batch and
throws `Observation time precedes previous observation` before calling
`transitionHumanGate` whenever `observation.at < lastObservedAt`. This applies
to new gates and to restored states, including restored pending gates. Because
the loop throws before building or returning a new ledger, rejected batches
leave the caller's ledger and prior state unchanged.

Equal timestamps remain permitted, so duplicate or same-millisecond
observations are still processed in supplied order. Deadline precedence is
unchanged: any observation at or after `deadline` yields `incomplete`, even if
it carries an authorized signal.

No persisted fields are added to `HumanGateState` or the completion ledger.
Because the last observed timestamp is not persisted, this check only enforces
ordering inside a single `replayHumanWorkflowGate` batch and does not claim
ordering across separately delivered batches. The caller and workflow runtime
remain responsible for serializing deliveries and enforcing cross-batch clock
order.
