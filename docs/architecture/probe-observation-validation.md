# Offline probe observation validation

`checkProbeRequirements` treats caller supplied observations as untrusted synthetic
evidence. It snapshots the requested target, capability list, context threshold and
observation fields once, then evaluates every requested capability against those
same values. Model and connection IDs must be nonblank strings, revisions must be
positive safe integers, and an observation must match the exact target revisions.

Structured output is verified only by the primitive boolean `observed: true`. Tool
support requires the primitive boolean `completed: true` and nonblank, matching
string call identifiers. Context evidence must be a positive safe integer at least
as large as the requested positive safe integer threshold. Strings, boxed booleans,
fractional values, infinities, coerced counts, blank IDs and malformed present
fields cannot satisfy a requirement. A missing evidence field is reported as
`missing`; a present, validly bound field that fails validation or its threshold is
`insufficient`.

Results contain only capability names and statuses, so raw prompts, arguments and
other observation payloads are not returned in diagnostics. These checks remain
offline and synthetic. They do not alter the live adapter, registry persistence or
activation policy, and do not establish provider conformance.

Focused coverage lives in
[`probe-observation-validation.test.ts`](../../packages/model-registry/test/probe-observation-validation.test.ts).
