# Missed head and queue recovery

This offline chaos test connects open pull request recovery to durable queue handoff. The sweep discovers two synthetic heads, resolves each pull request and snapshot, and admits each processing key once. A delayed webhook for the first head then reuses its retained admission. The queue consumer receives references backed by those same admissions.

The owned fake ports model two interruption boundaries. In the acknowledgement case, the workflow start and durable `started` handoff are recorded, then queue deletion fails. A replacement consumer replays the retained reference and workflow identity, confirms the same handoff, and acknowledges it. In the identity case, workflow start succeeds but the start response is lost before confirmation. The replacement cannot resolve the workflow identity, so the handoff remains `starting`, queue delivery stays retryable, and no second synthetic review or debit is recorded.

Each newly started synthetic run increments an execution set and posts a debit with `createLedgerPosting`; the full set of legs is checked with `reconcileLedgerPostings`. The second head is a control: it receives a distinct admission, workflow, execution, and balanced debit. These are in-memory simulations only. They do not exercise SQS, a Temporal server, provider calls, GitHub access, or real review delivery.
