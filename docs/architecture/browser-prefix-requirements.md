# Offline browser prefix requirements

`checkBrowserPrefixRequirements` compares caller-normalized CSS declaration groups
with exact browser and version targets and a caller-supplied, revision-pinned support
table. Each group carries one source location, a scope identity, and declarations
whose property and value strings are compared exactly. A required prefixed alternative
must occur in that same group with the exact same value. Declarations in another group,
even at another source location or scope, cannot satisfy the requirement.

The table explicitly records `required`, `not-required`, `partial`, `conditional`, or
`unknown` for a property and exact browser/version pair. Only `required` with a valid
`requiredVariant` can produce a missing-variant finding. Partial, conditional, unknown,
missing and contradictory entries stay inconclusive. A missing table revision is also
inconclusive. A missing entry for an explicitly selected target is reported as unknown;
entries for other targets are never used as a fallback. Identical duplicate entries are
equivalent, while conflicting requirements or variant names produce unknown.

The output retains source, scope, target, property, exact value, and the explicit variant
requirement. Provenance records the validator version, caller table revision and the
`static_tool` evidence ceiling. Inputs are bounded to 1,000 groups, declarations, targets
and table entries, 10,000 group/declaration target results, 128-character symbolic
identifiers and 2,048-character CSS tokens. Malformed data is rejected with a generic
error, and extra fields are not copied to output.

This helper is internal to `@ctr/evidence`. The caller remains responsible for
normalizing CSS, binding source locations to the reviewed revision, selecting targets,
and authenticating the pinned support table. It does not parse or execute CSS, fetch
compatibility data, or claim observed rendering failure. It does not run in the
PlatformScout sandbox and makes no claim that tests, drills, or load tests ran. The
sandbox-or-model-only manifest acceptance criterion and end-to-end integration remain
open for the runtime owners.
