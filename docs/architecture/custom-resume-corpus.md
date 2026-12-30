# Custom workflow restart corpus

`custom-resume-corpus.test.ts` exercises `runCustomWorkflowSmoke` against the
approved synthetic fork and join example. It builds bounded, deterministic partial
ledgers at the empty, start, fork, each single-sibling, both-sibling, join, and
finish cuts where those cuts are reachable. The sibling-only cuts are supplied in
both ledger orders. Every resumed execution is compared with its uninterrupted
run for terminal outcome and replay classification, and handler calls are checked
against the recorded nodes so completed work cannot repeat.

The corpus has separately labeled success and failure fixtures. It verifies that
an independent sibling remains runnable after either sibling fails, while the
join and finish stay prevented. Invalid controls check a join record that lacks
one successful prerequisite and an approval whose digest does not bind the
provided document bytes; both must fail before a handler runs.

This remains an offline synthetic smoke test. It does not issue or persist tenant
approvals, run real workflows, coordinate concurrent workers, or establish the
correctness of durable execution.
