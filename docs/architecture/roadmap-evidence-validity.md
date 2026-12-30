# Roadmap evidence validity in the offline smoke fixture

`runArchitectureRoadmapSmoke` previously validated identifiers, change
descriptions, project record text and specialist summaries with length bounds
only. That allowed whitespace-only values to satisfy schema parsing, including a
blank `change.id` paired with a matching blank `changeId`, empty-looking linked
or unrelated record text, and blank specialist summaries on either parallel
branch.

The runner now defines a `nonblank(max)` check that keeps the existing length
bounds (`1..80` for identifiers, `1..2000` for descriptions, record text and
summaries) and refines values with `value.trim().length > 0`. It does not trim
or normalize accepted strings, so comparisons remain exact and opaque:
`changeId === change.id`, unique `projectRecords` IDs, handler inputs and joined
evidence IDs retain their original characters and ordering.

Rejecting blank input happens before either handler is invoked, so a meaningful
unrelated record alongside invalid input cannot substitute for required linked
evidence. A blank summary returned by either `archGuard` or `specTrace` fails
that branch, prevents `join` and `finish` in `replayWorkflowGraph`, and leaves
`joined` undefined.

The versioned example graph (`workflow-architecture-roadmap-v1.json`), its
SHA-256 pin, preset registration, and authorization boundaries are unchanged.
This remains an offline synthetic fixture; it does not establish tenant
authorization, evidence provenance, live collection, production execution, or
§14 corpus acceptance, which remain open for the owner and engineering.
