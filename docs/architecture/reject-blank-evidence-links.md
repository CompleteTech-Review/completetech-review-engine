# Reject blank evidence links

DataGuard, LocaleGuard and PlatformScout assess caller-supplied evidence against a
finding in a consistent installation, repository and head scope. Previously they
already elevated only exactly matching reproduced observations, retained their
existing tier and outcome rules, and rejected scope mismatches. DataGuard and
PlatformScout already tested distinct padded IDs; current-head matches were
already covered in all three suites.

Finding IDs and report finding IDs must contain at least one non-whitespace
character under JavaScript's `trim` definition. Validation uses that test only:
IDs remain opaque and are compared exactly, including surrounding whitespace.
PlatformScout retains its 512-character limit; the other two retain their existing
limits. These three helpers require a string report finding ID and do not accept
null as an unlinked record. Their scope, outcome, tier and evidence rules remain
unchanged.

This assumes the caller provides trusted normalized snapshots and establishes
finding associations independently. Matching IDs do not authenticate reports,
establish provenance or completeness, authorize a scope, or prove the supplied
head is current. Engine and Action maintainers still need trusted integrations,
authoritative associations, current-head and revocation controls, and live CI
verification as described in the individual specialist evidence documents.
