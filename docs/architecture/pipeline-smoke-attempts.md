# PipelineGuard disposable deployment smoke attempts

`projectPipelineSmokeAttempts` is an offline adapter for already normalized,
independently verified deployment smoke attempts. The caller supplies a sanitized
expected deployment identity and environment, the trusted review scope, the
expected head and finding fingerprint, and whether the attempt snapshot is
complete. Every attempt carries its own deployment identity, environment, head,
finding association, run attempt number, outcome and verification result.

The adapter selects the highest numbered attempt matching the expected deployment
and environment and current head and finding fingerprint. This means a later
successful test rerun supersedes an earlier failing test attempt. Only the latest
attempt can project `test_reproduced`, and only when it is separately verified and
its test outcome is `test_failed`. A successful deployment check, passing test,
skipped test or environment setup failure cannot attest reproduction. Results for
the same deployment and environment bound to an old head or another fingerprint
are `stale`; no matching result is `missing`. An incomplete snapshot is `unknown`,
even when it contains a matching attempt. Complete empty snapshots report no CI
evidence; partial empty snapshots report unknown availability.

The selected result is projected through `evaluatePipelineGuardEvidence`, which
continues to enforce review scope, head binding, finding fingerprint correlation,
and monotonic evidence levels. This private module does not authenticate or ingest
attempts, create credentials, provision or deploy environments, invoke live
systems, or publish results. Public exports and live ingestion remain unchanged.
