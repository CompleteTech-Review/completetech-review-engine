# ArchGuard Madge cycle corpus v1

This note records an offline evaluation of `compareMadgeCycleEvidence` against
the fictional decoded graph pairs in
[`fixtures/evaluation/madge-cycle-corpus-v1/corpus.json`](../../fixtures/evaluation/madge-cycle-corpus-v1/corpus.json).
The labels were authored as canonical sets of repository relative module
identities, independently of the adapter output. A cycle matches only when its
entire sorted module set and its `new` or `existing` category match. Each
observation consumes one expected label, so duplicate observations cannot earn
multiple true positives.

The suite requires exact case ID coverage and checks each case before computing
aggregate scores. It covers a newly closed cycle, a persistent cycle with
reordered adjacency, two distinct components with similar filenames, and an
acyclic correction. The stale Madge version and stale head revision are
rejected cases; both fail before returning evidence and are counted as
unavailable (2), not as clean no-cycle runs. A deliberately perturbed expected
label produces one false positive and one miss. Reversing adjacency key and
edge order leaves membership scores unchanged.

| Membership category | True positives | False positives | Misses | Precision | Recall |
| ------------------- | -------------: | --------------: | -----: | --------: | -----: |
| New cycles          |              3 |               0 |      0 |      1.00 |   1.00 |
| Existing cycles     |              1 |               0 |      0 |      1.00 |   1.00 |

Unavailable rejected cases: 2. There are four accepted graph-pair cases. A
category with no expected or observed cycles has unavailable precision or
recall (`null`) at the individual case level; it is not converted to a perfect
score. Aggregate categories above have nonzero denominators.

This measures only the adapter and comparator on supplied decoded data. It does
not test Madge extraction, authenticate that Madge ran, execute a repository,
or exercise GitHub/CI. The corpus does not set or imply a quality floor. The
owner's quality target and any regression-gate policy remain open for the
owner's decision; companion evaluation data and CI policy were not changed.
