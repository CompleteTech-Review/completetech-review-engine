# Analytics duplicate emissions

`@ctr/evidence` compares caller-normalized before and after emission inventories. Each occurrence names a logical action, event, mutually exclusive execution path, source path and line, plus the caller's explicit expectation that the action emits once. An unresolved execution path is represented by `null`.

The comparator deduplicates repeated extraction of the same action, event, execution path and source location. It reports a duplicate only when distinct source locations on the same resolved execution path increase beyond one and the caller expects a single emission. The diagnostic includes before and after multiplicity and sorted source witnesses for newly added occurrences. Different actions and different execution paths remain separate.

Input bounds follow `analytics-event-emissions`: at most 1,000 occurrences per inventory, relative source paths up to 512 characters and source lines from 1 through 1,000,000. Action, event and resolved execution path identifiers are limited to 128 characters and the supported identifier character set.

This is an offline structural comparison. It does not inspect telemetry, count runtime emissions, infer whether execution paths overlap, or decide product tracking policy. Unresolved paths for actions expected to emit once produce an inconclusive advisory. Evidence remains `model_inferred`; source locations and caller assertions are not runtime proof.
