# FrontendForge and APIShield client contracts

The model registry keeps a small internal contract map for `frontend-forge` and
`api-shield`, keyed by manifest agent key. Each entry pins the specialist rubric
reference, obtains only the instruction message after the exact shared context
artifact, declares a provider-compilable wire shape, and parses complete returned
finding rows with the specialist's existing domain schema.

FrontendForge wire validation covers the complete response batch and enforces its
100 finding maximum before domain validation. APIShield accepts its four declared
finding kinds and retains each endpoint identifier exactly as supplied after the
existing schema validates it as nonblank. Both contracts reject extra response
properties, non-open or non-`model_inferred` findings, mismatched agent identity,
and unsupported runtime verification claims. These contracts do not register a
shared stage, activate a provider, or change policy.

Tests compile each declarative wire schema with `checkProviderRequest`, exercise
all finding kinds and valid rows, preserve a Unicode context prefix, and check
batch limits and rejected response shapes. They are offline contract tests and do
not call a provider.
