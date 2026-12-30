# PipelineGuard per-tool configuration selection

`runPipelinePackReportsWithConfig` is an internal offline entry point for the
PipelineGuard actionlint, zizmor and Hadolint report runner. Each requested tool
has its own repository identity and independently supplied platform and
repository configuration references. The entry point resolves every selection
with `selectToolConfigSource` before starting report execution. An unavailable
selection retains the selector's reason and does not reach either execution or
ingestion. Selected outcomes include the chosen source and opaque reference for
traceability; only that reference is passed to the low level runner.

The trusted caller must obtain base and head repository IDs from authoritative
metadata, bind them to the admitted snapshot, and provide canonical IDs. It must
obtain repository references from trusted same-repository configuration and
platform references from the trusted platform catalog. Pull request content,
repository names and paths are not trusted identity or configuration sources.
Fork selections use the platform reference even if a repository reference is
supplied. Same-repository selections use their repository reference when
present, otherwise the platform reference.

The existing `runPipelinePackReports` low level API remains compatible and
continues to accept an already selected `configurationRef`. This composition is
tested with fake execution and ingestion ports. It does not activate production
orchestration, install live tools, or change sandbox behavior; trusted execution
isolation and production activation remain with their integration owners.
