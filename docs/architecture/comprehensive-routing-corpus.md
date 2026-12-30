# Comprehensive preset routing corpus

This offline corpus connects `selectSpecialistCandidates` to
`runComprehensiveSmoke` using synthetic manifests parsed by
`AgentManifestV1Schema` and the repository's
[comprehensive workflow example](../examples/workflow-comprehensive-v1.json).
Selected keys are resolved to pinned synthetic specialist descriptors. A separate
mandatory roster is passed to the runner; it contains a policy specialist outside
optional selection and a security specialist that overlaps the optional set.
Assertions check the exact calls and terminal graph state.

The narrow documentation change selects only the documentation candidate. A path
under `src/auth/` selects both source and security candidates because path areas are
additive. Missing path information retains every optional candidate. In all three
cases mandatory specialists execute once, including the overlapping security
identity. Evidence controls verify that missing evidence and evidence returned by
the wrong agent fail the branch and prevent finish.

This is synthetic routing and evidence coverage. It does not change bot restrictions,
policy floors, pricing, or the production router, and it does not establish live
manifest trust, evidence provenance, provider execution, corpus-wide coverage, or
production preset behavior. The candidate selector and smoke runner remain offline
utilities; integrating trusted resolution and runtime enforcement remains open.
