# RaceWatch condition wait lock release check

`compareLockWaitRelease` compares caller-normalized wait sites across before and
after snapshots. Each site has a stable identity, explicit condition and
required-lock identities, actor, observed held-lock set, completeness flag, and
repository-relative source position. The caller resolves aliases to canonical
lock identities; the helper compares those identities as supplied and does not
parse source or infer condition-to-lock bindings.

A finding is emitted only for a stable site with unchanged condition and lock
binding and actor, complete before and after snapshots, known held-lock sets,
and evidence that the required lock was held before but is absent after. A
changed binding or actor is reported separately as a diagnostic. New sites,
conflicting duplicate records, unknown held sets, and incomplete snapshots do
not produce findings. Exact duplicate records are collapsed. Input is bounded
to 2,000 sites per snapshot, 100 locks per site, and 100 diagnostics.

Findings are `model_inferred` and advisory. This comparison does not establish
that a runtime wait released a lock incorrectly, claim a deadlock, perform
general lock-order analysis, or parse any programming language.
