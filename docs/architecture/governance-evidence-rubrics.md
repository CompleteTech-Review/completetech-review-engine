# Governance evidence rubric contracts

`GOVERNANCE_EVIDENCE_CONTRACTS` provides internal provider wire and domain contracts
for ModelGuard, PolicyAudit and TrustKeeper. Each entry binds the specialist key to
the rubric reference in its versioned specialist declaration, the rubric suffix, a
strict declarative wire shape and a parser for complete extended finding rows.

ModelGuard and PolicyAudit accept only model sourced, `model_inferred`, tier zero
evidence with a required summary. Their wire evidence objects reject arbitrary
details. After wire parsing, the existing core finding schemas enforce source and
level consistency, type ceilings, nested decision-key rejection and domain defaults.
This prevents a policy claim from presenting itself as tool verification and keeps
findings at or below the model inference level.

TrustKeeper retains the existing response wire schema. Its prompt embeds the shared
context in a single string, so the contract extracts the verified suffix by slicing
after the exact context prefix. Domain parsing checks the generic finding identity
and validates the projected type, explanation and recommendation with
`TrustKeeperResponseSchema`; a privacy leak therefore remains a TrustKeeper finding
and cannot be parsed as PolicyAudit.

These contracts compile through `checkProviderRequest` and are tested offline. They
do not register shared stages, activate providers or change policy. Trusted context
authorization and any execution or evidence provenance remain responsibilities of
the existing runtime and its callers.
