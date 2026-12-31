# Retry terminal wrapper propagation

`analyzeRetryTerminalWrapperPropagation` follows only explicit, operation-scoped
inner-to-outer translations supplied by the caller. A terminal classification is
reported when a translated outer error has a retryable classification and appears
in an outer policy's retry list. A terminal outer classification ends that cause's
path. Each diagnostic preserves the ordered error names, policy IDs, and available
source coordinates, with `static_tool` as its evidence ceiling.

Missing, unknown, or conflicting classifications and mappings the caller marks as
conditional produce incomplete evidence. Translation edges are joined by operation,
layer, and exact error identifier, so a name shared by another operation is ignored.
Converging causes are evaluated independently. Cycles are reported and traversal
stops on that path. Traversal examines at most 1,000 translation steps across all
origins; if another step is needed, it emits an incomplete diagnostic with the
current witness and stops, so later paths and origins may not be examined. The
analyzer does not infer behavior from exception messages or assume a translation
that was not supplied.

Inputs and aggregate retry-list entries are limited to 1,000; identifiers to 128
characters; paths to 512 characters. The caller must authenticate and bind every
normalized record and source coordinate to the reviewed snapshot. This private
offline helper does not execute tools or change package exports or runtime wiring.
