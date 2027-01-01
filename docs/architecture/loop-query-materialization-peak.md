# Loop query materialization peak

`compareLoopQueryMaterializationPeak` compares caller-normalized batch plans at
matched repeated query sites. Each site provides an ordered row count for every
fetch and one fixed projected byte count per row. Under the consuming lifetime,
each batch is released before the next fetch and the peak is the largest batch.
Under the retaining lifetime, batches remain live through the loop and the peak
is the sum of all batch row counts times the projected bytes per row. Empty
batches contribute zero, and an empty plan has a zero peak.

The comparator reports an increase in the retaining peak, with before and after
source locations and both lifetime bounds. It preserves stable function and site
identity and sorts diagnostics deterministically. A change in retained bytes can
be highlighted while total fetched rows stay the same when the caller's
projected bytes per row change; the two lifetime bounds also show the retention
growth for each plan directly.

Inputs must be complete, repeated sites with known non-negative safe integer row
counts and a known non-negative safe integer projected byte count per row. The
site and batch arrays are bounded. Malformed input throws; incomplete inventories,
unknown sizes, or unsafe byte products return an inconclusive result. Every
conclusion is `model_inferred`: this arithmetic does not observe runtime memory,
allocator overhead, garbage collection, object shape, or actual query results.
The caller owns the batch plan, fixed row-size estimate, identity stability, and
inventory completeness. This helper has no runtime activation or external calls.
