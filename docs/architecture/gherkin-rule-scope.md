# Gherkin Rule requirement scope

`correlateGherkinRuleScope` adapts bounded, caller-decoded feature records to the
existing requirement trace correlator. Each feature, Rule and scenario carries
an explicit name and source location. Features contain feature-owned scenarios
and nested Rules; each Rule contains only its own scenarios. Requirement tags
are normalized references with their own source locations. A scenario receives
references from its feature, its containing Rule (if any), and itself. This
keeps inheritance within one Rule and prevents a tag in a sibling Rule from
applying to another Rule's scenarios.

## Input bounds and results

The adapter accepts at most 10,000 features, scenarios, authorized targets and
input references in aggregate. Names and identifiers are bounded to 256
characters; relative source paths are bounded to 512 characters and lines must
be positive safe integers. Missing required arrays or malformed ownership
records are rejected. Repeated tags for the same kind and identifier collapse
to one trace link per scenario. `contributingLocations` lists the unique source
locations of those tags in path and line order.

Authorized targets are passed to `correlateRequirementTraceLinks`, which
resolves a link only when its scoped identifier has exactly one authorized
target. Multiple authorized targets remain in `ambiguous`; absent targets are
`missing` when the inventory is complete and `unknown` otherwise. All resolved
links remain `model_inferred`.

## Offline limits

Inputs must already be decoded and normalized by the caller. This helper does
not parse Gherkin, execute features, access a network, authorize targets, or
prove that extraction covered a complete revision. Callers must bind decoded
records and authorized targets to the intended snapshot. It is an internal
evidence module and does not change package exports, sandbox execution or
publication. Runtime wiring and any evidence promotion remain open for owner
review.
