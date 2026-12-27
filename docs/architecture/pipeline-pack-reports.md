# PipelineGuard offline pack reports

The PipelineGuard V1 manifest names actionlint, zizmor and hadolint at Tier 0. The
existing tool-pack runner checks exact versions against a validated pack, and the
SARIF normalizer already maps trusted Tier 0 output to `static_tool` evidence.
`runPipelinePackReports` connects those pieces for these three tool IDs. The
server supplies an already validated pack and a selected exact version, trusted
configuration reference and distinct artifact binding for each tool. Each
selected declaration must use SARIF. Missing declarations, mismatched versions,
failed execution, missing or invalid reports and ingestion errors remain visible
as individual failures; successful siblings retain their evidence and receipts.
Unknown or duplicate tool selections and duplicate artifact IDs reject the whole
request before execution. Successful receipts must be retained by the caller;
failures do not create receipts. Failure categories omit underlying error details.

The adapter copies inputs before dispatch so every invocation uses the same
admitted snapshot. The caller must authorize the snapshot, artifact bindings and
configuration references, ensure changed lines belong to the snapshot, and
validate the server pack. The injected trusted executor must enforce isolation,
resource limits and the supplied report byte limit and bind output to its
invocation. It is responsible for converting native tool output into the
supported SARIF 2.1.0 subset, including exact driver name and pinned version;
the runner does not convert native formats. The existing SARIF normalizer checks
those driver values on every run and rejects unsupported representations. An
executor response alone does not establish that a binary actually ran.

This is an offline integration boundary, tested with synthetic reports. It does
not install or execute tools, collect Actions run history, run deployment smoke
tests, or connect production orchestration. Cancellation is cooperative and does
not roll back ingestion that has already occurred. Live sandbox execution and
end-to-end validation remain for the integration owners.
The adapter is not exported from the package entry point; exposing it to other
packages requires a separately scoped integration change.
