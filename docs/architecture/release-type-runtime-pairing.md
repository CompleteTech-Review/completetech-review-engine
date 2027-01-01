# Release type and runtime pairing

`checkReleaseTypeRuntimePairing` compares caller-resolved public runtime and
declaration targets for the same package, subpath, and condition across base and
head revisions. For each output path, the caller supplies stable source identity
strings and states whether attribution is complete. A newly disjoint pair is
reported when the runtime and declaration source sets have no identity in common
at head, while the corresponding base profile had an overlap. Output paths may
change without affecting the comparison. Multiple origins are supported, so a
shared source identity prevents a false disjointness report.

The input is bounded to 1,000 profiles, 10,000 packed files and lineage records,
and 1,000 source IDs per output. Paths, package names, subpaths, conditions and
source identities are validated as bounded identifiers. A package name must
match across revisions. Missing targets, missing lineage, incomplete inventory,
and incomplete lineage (including bundled declarations whose full provenance is
unknown) produce inconclusive `static_tool` evidence. Comparisons only use
matching `(package, subpath, condition)` profiles.

This helper does not inspect or execute package code, resolve exports, infer
source lineage, inspect declaration semantics, or establish that caller-provided
identities and completeness claims are true. It does not prove TypeScript
compatibility or wire itself into shared exports, production checks, or policy
defaults. A trusted caller must resolve targets and provide accurate lineage
bound to each revision.
