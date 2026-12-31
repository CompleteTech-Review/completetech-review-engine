# ModelGuard output branch requirements

`compareModelOutputBranchRequirements` compares normalized before and after
contracts for explicit discriminator branches and supplied downstream consumer
paths. A `lost-consumer-requiredness` diagnostic identifies the branch ID,
discriminator path and value, and concrete consumer field path when that field
was required before and is no longer guaranteed afterward. Reordered branch
alternatives do not affect matching; branch identity and discriminator value
must both remain stable.

Each contract contains one discriminator path, shared unconditional required
paths, and branches with a unique ID, discriminator value, declared paths, and
required paths. Required paths must be declared. A nested consumer path is
required only when the exact path and every parent path are required by the
shared contract or selected branch. Shared requirements are combined with each
selected branch's requirements before comparing, so moving a requirement into
or out of the shared set does not produce a false loss. Consumer paths are
explicit path segments, not dotted strings.

The accepted normalized input is bounded to 20,000 visited values, depth 12,
width 1,000, and 512 UTF-16 units per string or key. Names use
`/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Duplicate paths, branch IDs, or
discriminator values are rejected. Unknown selected discriminator values,
ambiguous overlapping values, changed discriminator paths, malformed input,
cycles, and bound violations return one `inconclusive` diagnostic. Diagnostics
use deterministic code-unit ordering. Evidence is capped at `model_inferred`.

This helper compares only the normalized subset supplied by its caller. It does
not invoke models, execute tools, inspect source schemas, or claim general JSON
Schema equivalence. It does not change package exports or runtime wiring.
Focused offline verification uses
`packages/evidence/test/model-output-branch-requirements.test.ts`.
