# Required specialists on custom workflow resume

The [restart corpus](custom-resume-corpus.md) already checks which nodes can run
from each saved state. The [revision tests](custom-dag-revision-cutover.md) also
check crossed document and ledger identities. The
[branch resume matrix](../../packages/core/test/custom-branch-resume-matrix.test.ts)
keeps the approved bytes, identity and ledger together and varies only the
caller's [required specialists](custom-required-specialists.md).

## Synthetic approvals

Each fixture replaces the two routing nodes in the [custom example](../examples/workflow-custom-v1.json)
with independent specialist nodes under the same fork. Each has its own synthetic
approval for tenant `tenant-a`, key `fixture-custom`, document version and SHA-256
digest of the exact JSON bytes.

| Document version | Branch `alpha` | Branch `beta` |
| ---------------- | -------------- | ------------- |
| 1                | audit 1.0.0    | testing 3.0.0 |
| 2                | audit 2.0.0    | testing 3.0.0 |
| 3                | audit 1.0.0    | audit 2.0.0   |

The test first runs each graph through `runCustomWorkflowSmoke` without a
required list. It checks the successful trace and saves records from the returned
ledger. The beta-only cut keeps beta and its predecessors from that run. It is a
valid sibling completion order even though the sequential runner picks alpha first.

## Resume expectations

| Saved after `start` and `fork`        | Expected handler calls in order |
| ------------------------------------- | ------------------------------- |
| `alpha` only                          | `beta`, `join`, `finish`        |
| `beta` only                           | `alpha`, `join`, `finish`       |
| Both specialists                      | `join`, `finish`                |
| Both specialists, `join` and `finish` | None                            |

For versions 1 and 2, independently supplied matching pins must produce these
calls, append exactly their successful records and leave every node completed.
At every cut the test also requires rejection when the caller adds an absent
`supply` agent, requests the other revision's audit version, changes the testing
version, or names audit twice with equal or different versions.

For version 3 the same ledger resumes without requirements. Requiring either
audit version must fail because the other branch conflicts, even when one or
both branches have already completed.

Each rejection must report the specific pin or duplicate-set error and invoke
zero handlers. A full ledger must still reject invalid pins even though there
is no work left. Every resume checks the caller's entire ledger against a deep
copy.

These offline tests use synthetic approvals and handlers. They leave tenant
activation roles and trusted policy checks for the workflow and security owners
under #454. They establish neither durable scheduling nor coverage of the full
§14 corpus.
