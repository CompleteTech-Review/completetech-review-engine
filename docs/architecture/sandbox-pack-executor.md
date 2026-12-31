# Offline sandbox tool-pack executor boundary

`createOfflineToolPackExecutor` adapts the existing `ToolPackPorts.execute`
contract to an injected `SandboxPackBackend`. It creates a fresh request from
the runner's pinned tool ID and version, trusted configuration reference,
admitted snapshot identity, and format-specific report byte limit. It does not
copy arbitrary execution input into the backend request.

Every request requires a read-only admitted snapshot, a fresh writable scratch
area, explicit positive CPU, memory, filesystem and time budgets, and
proxy-only egress. The request contains no command, repository-controlled
environment, credentials, arbitrary mounts, or host paths. Configuration is
identified by its opaque trusted reference; the backend must resolve that
reference through trusted policy.

The executor validates that the budget object has exactly the four own fields
shown in `ToolPackBudgets`, each a positive safe integer. It reads those values
once at construction and retains a frozen explicit snapshot for every request.
Inherited fields and extra own keys are rejected before any backend call.

The backend acquires one session per call and must return its isolation class
(`microvm` or `gvisor`) and the snapshot ID and content hash it actually bound.
The adapter verifies both before calling `run`. A missing or mismatched
confirmation fails closed. Concurrent invocations acquire independent sessions.
Each acquired session is disposed after success, failed start, invalid report,
or cancellation. A cancellation races the run and triggers disposal; the
backend's `dispose` operation must terminate any still-running work. A late
completion cannot reach `runToolPackReport` for ingestion. Cleanup failure also
fails the execution, so the runner does not ingest its report.

On success, the executor copies the report's visible byte range and captures
its repository root before disposal. Cleanup cannot change the bytes or root
that the runner later validates and sends to ingestion. The runner still rejects
empty or oversized reports.

This is an offline boundary and recording-fake tests exercise its request and
lifecycle contract. It does not select or implement a backend, provision a
host, or execute a real tool. A production backend must enforce the declared
isolation, ensure the snapshot is immutable and bound to the admitted identity,
create and destroy private scratch storage, enforce all four budgets, prevent
credential and host access, restrict network traffic to the approved proxy,
bound report generation, and terminate work on cancellation. Host separation,
patching, isolation escape testing, and operational ownership remain open under
the sandbox-host work and ADR-0008 deployment prerequisites.
