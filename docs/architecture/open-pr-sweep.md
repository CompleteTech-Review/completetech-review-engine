# Open pull request recovery sweep

The offline coordinator in `apps/worker/src/open-pr-sweep.ts` periodically iterates
trusted installation and open-head inventories and calls a durable admission port.
It avoids overlapping sweeps within one coordinator, isolates individual failures,
and reports incomplete inventory or admission as failures for a later retry. The
caller supplies the interval; there is no selected production cadence. Scheduling
starts after the first interval and stopping it does not cancel an in-flight sweep.

The existing single-head helper in `packages/db/src/open-pr-head-recovery.ts`
checks snapshot tenant, installation, PR and head bindings and uses the same
processing key as webhook admissions. Its tests demonstrate reuse with a synthetic
atomic admission port. This does not itself enqueue a workflow.

The coordinator is not connected to a production scheduler or inventory. Before
activation, an operator and implementer must provide authoritative, paginated
installation/repository/open-PR discovery, current access and draft checks, and a
crash-safe enqueue implementation using the same atomic snapshot/run admission and
workflow handoff as webhook processing. Inventory and admission errors must remain
retryable; a run record alone does not prove that a workflow was enqueued. Multiple
processes may sweep concurrently, so correctness must come from durable shared
idempotency, not the local overlap guard. Live GitHub and infrastructure behavior
remain unverified. Sweep metrics and alerting are separate work.
