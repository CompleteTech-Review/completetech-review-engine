# PipelineGuard CI evidence

The PipelineGuard manifest already names disposable deployment smoke tests at Tier 1.
The generic evidence runtime supports JUnit and assigns test evidence a level, while
SARIF uploads and check annotations have separate scope and provenance controls.
A test report's location is a test definition, not proof that it reproduces a
particular deployment finding.

`evaluatePipelineGuardEvidence` is an offline projection for a trusted snapshot. Its
caller must supply the installation, repository and head from the trusted review run,
authorize every source, bind it to the installation, repository and head,
verify the source and tier, and establish an explicit correlation to the finding's
fingerprint from the evidence. A fingerprint or outcome supplied by the report itself,
a matching file, or a successful check run is not sufficient proof. Only a reproduced
match can raise a level, and the projection never lowers an existing level. Mixed
installation, repository or head scopes between the review run and snapshot, a
different finding head, mixed scopes within the snapshot, and invalid tiers reject
the entire snapshot. An incomplete snapshot produces
`unknown` and cannot raise a level. A complete empty snapshot produces `none`;
`pipelineGuardCiEvidenceText` supplies plain wording for presentation.

This is not an ingestion or authorization endpoint. The upload route currently
accepts SARIF, not smoke-test evidence, and no production adapter establishes the
required finding correlation or invokes this projection. The card and review summary
are not wired to it. The integration owners must build and verify those connections
using the upload binding dependency and trusted source contracts; they must not claim
absence from a partial or stale view. Live Action, alert and check-run behavior and
disposable deployment execution have not been verified here.
