# Exhaustive workflow graph replay checks

`packages/core/test/dag-replay-exhaustive.test.ts` compares
`replayWorkflowGraph` with a test oracle built from transitive ancestor reachability.
The generator enumerates every forward dependency choice for valid two through five
node documents whose nodes all contribute to the finish node. For each graph it
enumerates every legal partial history, including successful and failed terminal
records whenever all direct prerequisites succeeded and the absent-record choice
for every node.

Each history is replayed with the original ordering, reversed node and record
orders, and a rotated node order with a permuted record order. The assertions check
all four output sets, that every document node appears exactly once, and that replay
does not mutate the document or history. A reverse-defined 128-node chain exercises
the document limit. A diamond with one failed branch checks mixed outcomes, while
explicit invalid histories check completions behind failed and absent prerequisites.

The suite is deterministic: graph and history enumeration use fixed index order,
and failures include the active Vitest case context. It tests graph classification
only; it does not change document validation, node execution, or Temporal behavior.
