# Journey exclusive branch reentry

`compareJourneyExclusiveBranchReentry` compares two caller-normalized
`JourneyStateGraph` values. Callers supply flow-qualified entry states,
mutually exclusive state pairs, and reset states. The helper does not decide
which states are incompatible or what constitutes a reset.

For every entry and pair in the same flow, bounded breadth-first traversal
searches both visit orders. Entering a declared reset clears the visit history.
The result reports a conflict only when the after graph has a path visiting
both pair members without an intervening reset and no such path exists in the
before graph. The witness is shortest by edge count; sorted flow-qualified
edges and references make ties deterministic. Cycles are bounded by the finite
state and visit-history search space. State identity always includes `flowId`.

Graphs are limited to 5,000 states and 20,000 edges each; references and pairs
are limited to 5,000 each, and each comparison has a 100,000-step traversal
budget. Incomplete graphs, dangling edges, missing after-graph references, or
budget exhaustion produce `inconclusive`, with no partial findings. A pair
member absent from the before graph cannot form a pre-existing conflict.
Results carry `model_inferred` evidence: they describe supplied graph data and
caller declarations, do not execute a UI or browser, and do not prove that
states, transitions, incompatibility, or reset semantics match runtime
behavior. The helper remains internal to `@ctr/evidence` and is not exported
from the package entry point.
