# SpecTrace shared background fanout replay

The versioned synthetic corpus at
`fixtures/evaluation/shared-background-fanout-v1/corpus.json` moves the
`account-ready` feature background step into Rule alpha while keeping all
scenarios in place. The two alpha scenarios have the same display name and
independent authorized requirement links. Alpha retains the moved setup, and
also retains an equivalent setup identity alongside the feature level `auth`
step. Two same-named beta descendants lose `account-ready`; a gamma descendant
retains the same setup in its Rule background.

The labels identify the exact scenario ID, lost step identity and source line,
after-scenario line, and associated requirement target. The replay matches these
tuples one to one. The detector reports no losses for the feature-level step
move: TP 0, FP 0, FN 2, precision undefined (0 predictions), and recall 0/2
(0.00). An after snapshot with missing Rule membership is inconclusive. That
case is counted separately (one indeterminate candidate) and is excluded from
both denominators.

On hand-labeled candidate report rows, removing one affected beta descendant
while preserving the remaining one-step count yields TP 1, FP 0, FN 1,
precision 1.00 and recall 0.50. Crediting the restored sibling instead of the
second affected descendant keeps the report count at two but yields TP 1, FP 1,
FN 1, precision 0.50 and recall 0.50. This sensitivity check shows that the
labels detect descendant and requirement attribution errors even though the
current detector misses the feature-level move.

This is a deterministic local replay of caller-parsed synthetic records. It
does not parse Gherkin, authenticate stable scenario identities or authorized
requirement links, validate semantic equivalence of supplied setup IDs, or
establish live GitHub state. No production behavior, external corpus, or
owner-approved evaluation floor is changed.
