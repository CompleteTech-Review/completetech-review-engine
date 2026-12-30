# Tool update run identity

`evaluateToolUpdate` requires each changed tool's baseline and candidate receipts to
carry distinct, nonblank `runId` values before it compares precision. A receipt replay
with the same run ID remains the same evaluation identity even if its `replayed` flag
differs and the caller recomputes both receipt bindings. The function leaves that
tool's comparison unavailable and fails the overall update. A separate run with the
same scores is still compared using the existing precision tolerance policy.

Tools are evaluated independently. If one changed tool reuses a run identity, its
comparison is unavailable, while a valid sibling comparison remains in the result;
the overall update fails because every changed tool must pass. An unchanged inventory
still returns `unchanged` without requiring receipts or bindings.

Offline tests cover an identical receipt, a replay-flag variation with fresh trusted
bindings, distinct runs with equal scores, blank identity, and a mixed valid/invalid
inventory. They establish the local decision logic only. The caller remains
responsible for authenticating receipt provenance and independently trusting
inventory and receipt bindings; distinct IDs alone do not prove that separate
evaluations actually ran.
