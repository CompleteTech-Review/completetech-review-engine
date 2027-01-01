# PipelineGuard offline baseline collection

`collectPipelineBaseline` composes the existing PipelineGuard static report pack
runner with the paged Actions history reader. The caller supplies the validated
pack, admitted snapshot, distinct artifact bindings, pinned tool configuration
references, authorized repository and head, expected workflow identities, and a
reader that returns normalized pages. No executable or Actions API is invoked by
this composition layer.

Before starting either operation, the collector checks that the repository scope
has a valid identity and that the scope head matches the admitted snapshot and
every report binding. A mismatch fails with `invalid_scope` before the reader,
executor, or ingestion port is called. Report inputs are copied before asynchronous
work begins.

The returned `tools` list preserves the per-tool success or failure outcomes from
`runPipelinePackReports`, including valid siblings when one report fails. The
separate `history` projection retains page coverage, pending runs, ignored heads,
and truncation according to the existing bounded history contract. An unavailable
or incomplete history view does not erase static report outcomes. Successful
Actions runs do not reproduce findings or raise evidence levels; tool reports
remain `static_tool` evidence under the ingestion contract.

The reader and executor are injected. This module does not fetch Actions data,
execute binaries itself, or grant authorization. Callers remain responsible for
authorizing the repository, snapshot, configurations, and artifact bindings.
