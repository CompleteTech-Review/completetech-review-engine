# Posted history identities

`projectPostedFingerprintHistory` accepts a caller-authorized complete receipt batch for one tenant, repository, pull request, fingerprint algorithm and anchor codec. Every identity and fingerprint value must be a string containing at least one non-whitespace character, including values on summary, planned and failed observations. Whitespace-only values block the whole batch, even when earlier rows were valid; no partial history is returned.

Nonblank values remain opaque and are preserved exactly. The projection does not trim or normalize identifiers, and repository comparison remains case-insensitive as defined by the existing projection. A confirmed inline observation contributes its fingerprint once; summary, planned and definitively failed observations contribute none. Identical receipt replay collapses, while conflicting replay and ambiguous outcomes block.

This validation does not authenticate a receipt or establish batch completeness. The caller must authorize the source and guarantee that the batch covers the full relevant publication history before using the projected history. The projection and planner remain offline helpers; storage, resolution and live publication policy are outside this contract.
