# Offline AccessFirst ARIA rule evidence

`mapAriaRuleEvidence` maps caller-normalized observations from an executed static
semantics or ARIA lint tool to a caller-supplied versioned WCAG mapping. Execution
provenance is a separate argument, never taken from report metadata. The caller
must authenticate execution, tool and exact version, bind the report to that run
and the reviewed snapshot, and establish that the mapping is authoritative and
accurate. The `executed` marker is an assertion, not proof. No tool, source file,
network or sandbox is accessed by this component.

Tool and mapping versions allow `+` for build metadata. The full tool version,
including build metadata, must match the reviewed mapping exactly.

Mappings are keyed by exact tool, tool version and rule identity. Duplicate keys
are rejected. Each mapping has one static finding type (`semantics` or `aria`)
and one to ten distinct WCAG criterion identifiers. Syntax is checked, not the
validity or applicability of the criteria. The mapping version is supplied by the
caller; the validator version is fixed by the implementation. Observations retain
input order and duplicates, exact rule and source coordinates. An unmapped rule is
explicitly marked `unmapped`, has no finding type and has an empty criteria list;
it is not a complete AccessFirst finding or a passing result. Location lines and
optional columns are positive integers; end coordinates, when present, cannot
precede the start. Paths are bounded relative repository paths. Column units and
end-coordinate conventions must be established by the producer and retained by
its adapter. Unrecognized metadata and raw messages are not copied.

Inputs are limited to 1,000 observations and 1,000 mappings, 128 characters per
identifier and 512 per path. Invalid input rejects the entire call with a fixed
error and does not echo values. Empty input does not establish a clean review.
Each diagnostic carries Tier 0 `static_tool` evidence only, conditional on the
caller verifying provenance. Static results cannot claim keyboard, focus or
contrast reproduction, conformance, or runtime behavior. The existing AccessFirst
review contract already sets those ceilings and declares the Tier 0 capabilities.

This internal module does not alter shared exports, the manifest, UI or CI, and
does not implement a sandbox, external tool, ingestion, or actual execution.
Integration owners must supply pinned tools, authenticated snapshot and execution
binding, reviewed mappings and end-to-end verification; the product owner retains
any decisions about baseline configuration and coverage. Original specification
sections are unavailable.
