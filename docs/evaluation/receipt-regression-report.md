# Offline receipt regression report

`receiptRegressionReport(roster, policy)` compares an explicitly supplied roster of
baseline and candidate recorded receipt pairs. Each roster identity is caller supplied,
unique, bounded, and returned in lexical order. A missing side or a receipt whose run
did not complete is reported as `not_comparable`. The overall report remains
`regressed` if any individual pair regresses, even when another pair improves; otherwise
it is `not_comparable` if any pair cannot be compared, and `passed` only when every
pair is comparable and within tolerance.

Supply receipts obtained from the trusted store and independently trusted recorded
configurations for one tenant. Receipts do not carry tenant IDs, so tenant isolation
and the authenticity of both inputs remain the caller's responsibility. Every supplied
receipt is validated through `groupedReceiptReport`, including configuration bindings,
evidence digests, completed metric counts, and conflicting run IDs. `comparePrecision`
then applies the version 1 policy to each complete pair and retains its exact corpus,
configuration digest, and runner-version checks. Policy tolerance is an inclusive
maximum absolute precision decline from 0 to 1.

Before precision is compared, each pair must use distinct run IDs and have matching
completed case ID sets. Corresponding cases must agree on expected finding counts and
clean classifications, while result order is irrelevant. A pair without this evidence
is `not_comparable`; a baseline can still be reused across distinct comparisons. See
[receipt case parity](regression-case-parity.md).

The report compares pairs individually. Pooled averages cannot clear an individual
regression: improvements in one roster entry must not cancel a decline in another.
Reordering the input roster does not change the returned order or result. This is a
deterministic offline calculation; it performs no inference and adds no production
threshold, repository gate, or live system integration. Hash and receipt consistency
checks do not authenticate who wrote the receipt or prove that a provider executed.
