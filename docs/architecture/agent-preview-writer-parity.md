# Per-agent check preview and queue contract

`renderDryRunPayload` can include `perAgentCheckPreviews` when previewing is explicitly enabled. The preview is opt-in, contains only completed specialist executions, and does not write check runs. The aggregate check and review payload are unchanged when previews are enabled or disabled.

`createPerAgentChecks` independently receives the complete specialist result roster. It queues checks only when `enabled` is explicitly `true`, and only for entries whose status is `completed`. Missing mandatory agents, failed specialists and skipped specialists remain in the workflow roster but do not produce per-agent checks. Every queued request uses the run's head SHA, a run-specific external ID (`run:<runId>:agent:<agentId>`) and the run dashboard URL.

The preview describes eligible work; it is not a queue acknowledgement. A queue acknowledgement exists only after the writer returns a response that matches the request. A rejected or mismatched create leaves that agent uncertain, and the creation object does not expose it as confirmed. Callers must reconcile the uncertain request before retrying.

`packages/review/test/agent-preview-writer-parity.test.ts` compares preview entries with requests captured by an in-memory writer from the independently supplied full roster. It covers default and explicit disablement, an optional completed agent, an implied missing mandatory agent, failed and skipped results, two distinct run heads, write-free previewing, aggregate payload invariance and failed-create confirmation integrity. This contract does not change transport, resume policy or live check configuration.
