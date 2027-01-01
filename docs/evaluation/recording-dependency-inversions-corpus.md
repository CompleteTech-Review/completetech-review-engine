# Recording dependency inversion corpus

`recording-dependency-inversions-v1` is a fictional paired-inventory corpus for
`compareRecordingRuleOrder`. Its five independently labeled cases cover a
producer moved behind two consumers, an unrelated inserted rule, an identical
producer name in another file, an inversion already present in the baseline,
tied positions, a removed dependency, and a cross-group reference. Expected
findings include the ruleset, group, producer, consumer, and both sides'
producer and consumer file, group, name, and explicit order positions.

The Vitest evaluation calls the real offline comparator. It matches complete
findings one to one: each expected label can consume only one identical actual
finding, including its locations and positions. Across the corpus, 2 expected
edges produce 2 true positives, 0 false positives, and 0 misses (precision
1.00, recall 1.00). The four cases labeled with no findings are also asserted
individually to have zero false positives. Reversing each inventory's rule and
dependency arrays while preserving explicit positions produces the same scored
findings.

This score describes only the supplied synthetic examples and the comparator's
handling of normalized data. The fixture supplies dependency edges directly;
it does not parse rule files, infer dependencies from query strings, run
Prometheus or promtool, or establish runtime behavior. It provides no evidence
about inventory completeness, caller dependency resolution, or real-world
precision and recall, and it does not set an owner-approved quality floor.
