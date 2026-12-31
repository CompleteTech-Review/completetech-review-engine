# Model object closure corpus

`model-object-closure-corpus-v1` is a fictional offline corpus for
`compareModelClosedObjectSchemas`. Paired decoded schemas cover both transition
directions in sibling objects, a dotted property name beside the equivalent nested
path, a root transition, reordered property declarations, and an unchanged pair.
Two further pairs use unsupported schema vocabulary and exceed the traversal depth;
they are reported as inconclusive and excluded from scoring.

The Vitest evaluation matches independent expected labels one to one by case,
direction, and path segments. The five scorable observations produce 5 true
positives, 0 false positives, and 0 false negatives: precision 1.00 and recall
1.00. The test also checks a deliberately reversed direction and a path collision
that collapses `['metrics.latency']` into `['metrics', 'latency']`; both mismatches
are counted as a false positive and a false negative.

These measurements describe only the supported cases in this small synthetic
corpus. The two inconclusive cases provide no scored evidence. Results remain
`model_inferred`; the comparator makes no provider calls and does not establish
that any provider enforces extra-key rejection. The corpus sets no quality floor
or CI policy, and those policies remain unchanged.
