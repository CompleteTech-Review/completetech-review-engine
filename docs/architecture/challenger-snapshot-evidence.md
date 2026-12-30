# Challenger counterevidence in an authorized snapshot

The focused synthetic smoke test combines the existing adversarial workflow runner
with `createSnapshotRetrieval`. It constructs the reader from the fixture's admitted
files and has the challenger inspect the exact companion path
`tests/rounding.spec.ts` for a statement that contradicts the primary's proposed
rounding finding. The changed source file and workflow input stay the same across
the paired fixtures; the companion evidence is present in one snapshot and absent
in the other. The test records the path inspected, the finding ID and agent
attribution, the challenger's vote, and the ordered primary → challenger → arbiter
trace. With the evidence present, the challenger dissents and arbitration leaves
the dispute for human review because verifier evidence is not supplied.

An absent path and a synthetic retrieval exception both produce an explicit
`abstain` assessment for the same finding. The arbiter receives that assessment,
and the trace shows arbitration ran. Under the existing vote policy, abstention
does not count as dissent, so the outcome is `not_disputed` with `no_dissent`;
this result does not establish that the primary finding was disproved. Callers
must preserve the assessment and interpret that outcome with this limitation in
mind. The smoke runner's assessment schema has no retrieval-status field, and this
example does not change it or the vote policy.

This is a controlled offline search over files that the trusted test caller has
already admitted to a single snapshot. Exact-path lookup can only return content
from that supplied snapshot. Handlers receive no filesystem API, and the test uses
no live provider or service. It does not establish that a production caller
authorized or completely captured a snapshot, that the companion test is relevant
or trustworthy, or that a real challenger will find all counterevidence. It does
not sandbox arbitrary JavaScript handlers, integrate retrieval with a model runtime,
or change preset activation. The owning runtime team still needs to bind and
authorize snapshots and handle retrieval failure explicitly at the model-facing
tool boundary before this pattern can support an operational claim.
