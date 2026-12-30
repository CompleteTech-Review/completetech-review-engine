# Offline TrustKeeper Presidio output summary

Refs #519 (`CTR-E15-F10-T03`).

`summarizePresidioOutput` accepts already normalized span observations for one
output. The caller supplies a list of authorized output
IDs, the selected output ID, the reviewed revision, the analysis revision, the
coordinate system and the known character length. The output ID must be in the
caller supplied authorization list and the analysis revision must equal the
reviewed revision. Supported coordinate systems are UTF-16 code units, Unicode
code points and UTF-8 bytes; offsets and the supplied length must use the same
coordinate system.

Each span contains only an entity identifier and half-open `[start, end)` offsets.
Identifiers and offsets are bounded and validated against the known length. Exact
duplicate spans for the same entity count once; overlapping spans with different
offsets each count. Results are ordered by entity identifier. Unknown properties,
including text, matched values and explanations, are ignored. Invalid input raises
the fixed message `invalid normalized input`, without echoing rejected values.

The analysis state is `missing` when no analysis is supplied, `incomplete` when a
caller reports incomplete analysis, and `completed` for an explicitly completed
report. An empty completed report therefore remains distinct from unavailable or
partial analysis. Results carry `model_inferred` evidence at Tier 0.

This is an offline adapter, not an authorization system or scanner. It trusts the
caller to provide the correct authorization set, revision binding, coordinate
system, known length and normalized Presidio observations. It does not run
Presidio, inspect or retain output text, verify provenance, or make a privacy,
compliance or live execution claim. Production scanner integration and independent
verification of caller supplied bindings remain open.
