# TestPilot expected retry inventory

`assessTestPilotExpectedRetryInventory` is a private offline adapter for a caller-normalized CI retry inventory and an independently supplied roster for the same installation, repository and head. Each roster entry is a `(runId, suiteId, testId)` identity; all three values participate in comparison, so equal test IDs in separate runs or suites remain distinct. The roster and attempt inventory are each bounded to 2,000 rows, and duplicate roster identities are invalid.

The adapter compares distinct represented chains with the roster and returns sorted `missing` and `unexpected` identities, along with a deterministic sorted `expected` roster. `complete` is true only for an exact match. Attempt scope disagreement, including stale rows from another head, is rejected. Retry attempt counts, markers and terminal selection are delegated to `projectTestPilotRetryOutcomes`; only its selected terminal evidence is assessed.

When the roster and represented chains disagree, the assessment remains available for inspection, but each finding keeps its input evidence level because the inventory is incomplete. A complete roster uses the existing CI assessor's normal evidence-level rules, including a final pass superseding an earlier failure. This adapter does not select producers, run CI, ingest results, authenticate caller-provided identities or establish the trustworthiness of the roster. It is not exported from the package barrel.

Offline tests cover a missing suite, equal test IDs across runs, duplicate expected identities, deterministic missing and unexpected identities, stale head rows, terminal pass after failure and an exact complete roster.
