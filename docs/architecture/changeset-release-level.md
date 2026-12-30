# ReleaseGuard Changesets release level evidence

`checkChangesetReleaseLevels` compares caller-normalized public export removals
with caller-normalized Changesets package and bump declarations. The caller also
supplies the release package set and explicit mapping from each exported package
identity to a release package. Each removal carries its own required level;
the checker does not decide whether a removal should be a patch, minor or major.

Competing declarations for one release package are reduced to the highest level
(`major` above `minor` above `patch`). A package produces one `insufficient-bump`
diagnostic containing only the removed symbols whose explicit requirement is
higher than that level. A package with no declaration produces one
`missing-declaration` diagnostic containing its removal identities. Satisfied
requirements produce no finding. Unmapped and multiply mapped exported package
identities produce `unmapped-package` and `ambiguous-package-mapping`
diagnostics; no policy is inferred to resolve them. Findings retain package,
entry point, symbol and namespace identities, and generic package coverage is
not emitted alongside these level findings.

Inputs are bounded to 1,000 release mappings, removals and declarations. Package
names, entry points and exported names use the same conservative syntax bounds
as the public export comparison. Duplicate release packages and duplicate
removed identities are rejected. Diagnostics carry `static_tool`, which denotes
the offline calculation ceiling, not proof of extraction or execution. This
module does not read files, parse Changesets, publish versions, run release
automation, infer compatibility, or infer pre-1.0, private-package or
organization policy. Callers must authenticate and bind normalized evidence to
the intended snapshots and provide a trusted package mapping. The module is not
wired to filesystem extraction or release automation.
