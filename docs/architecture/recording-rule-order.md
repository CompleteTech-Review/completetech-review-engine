# Prometheus recording rule order comparison

`compareRecordingRuleOrder` compares two caller-normalized inventories and
reports a retained direct dependency when its recording rule moves from before
its consumer to after it. Each inventory supplies ordered rules and explicit
consumer-to-producer name edges. Edges are considered only when the producer is
unique in the consumer's ruleset, group, and file. Findings include the
producer and consumer locations and positions on both sides, and are sorted by
ruleset, group, producer, then consumer.

Rule identity is `(ruleset, group, kind, name, file)`. Order positions are
nonnegative safe integers in a sequential group. Inventories are limited to
10,000 rules and 20,000 edges; identifiers are at most 512 characters and
relative file paths at most 1,024 characters. Duplicate identities or edges,
malformed identities, and edges whose consumer is not in the inventory are
rejected. A missing matching producer, a missing retained dependency edge, unavailable
rules on either side, and tied order positions are treated as unknown and do
not produce an inversion. Same-named recording rules in other files are outside
the resolution scope; duplicates within the same scope have identical rule
identities and are rejected during normalization. Unrelated inserted
rules do not affect the comparison.

The internal helper has a `static_tool` evidence ceiling and is not exported
from the package entrypoint. It consumes normalized data and does not parse
PromQL or rule files, resolve dependencies from expressions, infer evaluation
across groups or files, execute Prometheus, or establish a runtime outage.
Completeness and correctness of caller-provided inventories and dependency
edges remain unproven. The focused offline tests use synthetic data only.
