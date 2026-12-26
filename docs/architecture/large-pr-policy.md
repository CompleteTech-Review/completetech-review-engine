# Large pull request policy

<!-- ctr-key: CTR-E07-F04-T03 -->

The local policy for #774 selects a review mode from a precomputed changed-line
count, an automatic review limit, and an explicit full-review decision. The
limit is supplied by the caller as `maxChangedLinesAuto`, corresponding to
`max_changed_lines_auto` in the issue. Both counts must be nonnegative safe
integers. Invalid counts fail before a review mode can be selected.

| Changed lines         | Explicit full review | Review mode  |
| --------------------- | -------------------- | ------------ |
| At or below the limit | Either               | Full         |
| Above the limit       | False                | Summary only |
| Above the limit       | True                 | Full         |

The boundary follows the issue's use of “above.” The local caller supplies the
aggregate size and the decision. Tests use synthetic inputs and cover the
threshold, explicit trigger, zero limit, and invalid counts.

This component provides mode selection for local inputs. Applying the policy to
a review requires a changed-line total from the immutable PR snapshot, a limit
from trusted base-branch policy, and a review execution path for each mode. An
explicit full review requires an authorized, audited decision for the same head
from the command path tracked in #358 and #359.

The [replacement engineering contract](../spec/replacement-contract-v1.md)
requires the runtime to preserve mandatory review disciplines (CTR-REQ-003) and
keep incomplete required work non-passing. Comparison against the original
specification remains open in #236.
