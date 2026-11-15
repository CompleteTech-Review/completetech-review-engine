# Review worker

The Temporal workflow prepares a stable review identity and calls a completion
activity. An unconfigured worker returns `review_execution_not_configured`; a
positive preparation `agentCount` is not evidence of execution. An explicitly
configured worker instead runs the fixed mock pipeline for a trusted, persisted
run and records its receipt and terminal state together. Completed execution may
still have a blocking decision. See [persisted mock execution](../operations/persisted-mock-execution.md)
for configuration, tenant binding, routing, replay and limitations.

Configured workers poll a tenant and deployment specific task queue; the default
unconfigured worker polls the separate `completetech-review` queue. A trusted
workflow producer must use the same routing function and deployment configuration
as its worker. There is no integrated workflow producer in this slice. Tenant
checks remain mandatory inside the executor and database.

Neither path publishes a GitHub review. This partial implementation does not
satisfy the M0 integration gate (#341 and #256), establish original specification
coverage (#236), or demonstrate live Temporal service transport, history or
production provisioning. Previously completed workflow histories are not rewritten.
The in-process workflow tests exercise activity composition, not a Temporal service.
