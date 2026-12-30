# AccessFirst axe observation adapter

`evaluateAccessFirstAxeObservations` adapts a bounded, decoded subset of an axe
report to `evaluateAccessFirstCi`. It accepts explicit rule IDs and sanitized
node target strings from violations, passes and incomplete results. It does not
accept HTML, descriptions or arbitrary report metadata. The input is capped at
100 rules per result class, 200 nodes and 1,000 target strings; mappings are
capped at 500 entries.

The caller supplies independently trusted installation, repository and head
scope, source, tier and whether execution completed or was skipped. These values
are assertions from the integration boundary, not verified by this pure helper.
The caller also supplies exact axe-target to existing finding-target mappings.
Targets are compared as whole strings, preserving path segment boundaries.
Conflicting mappings for one exact axe target are rejected. No identity is
guessed from selector fragments, markup or descriptions.

Only nodes in completed violations become failed CI observations. Pass nodes are
passed observations; incomplete nodes and skipped executions cannot confirm a
failure. The existing evaluator enforces finding scope, head binding and the
evidence ceiling, including its ARIA and semantics restrictions. Both returned
card and summary describe the result and distinguish incomplete, passing,
unmapped and absent observations.

This helper is separate from the static accessibility mapper. It does not
execute axe, access a DOM, authenticate provenance, ingest uploads or connect to
a browser or native endpoint. A caller must bind sanitized data and trusted
metadata to the same completed run and snapshot. End-to-end integration and live
verification remain open.
