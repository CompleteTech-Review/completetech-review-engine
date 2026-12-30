# Pack selection consistency

`runToolPackReport` captures every primitive input and the selected tool
declaration once before validation. It reads `pack.schemaVersion`, `pack.tools`
(selecting the declaration from that single map), `declaration.version`,
`declaration.normalizer`, `request.version`, `request.configurationRef`,
`request.expiresAt`, `request.changedFiles`, and all `binding` and `snapshot`
identifier fields once.

Before calling either port, the runner verifies that the captured values are
strings matching their required formats, that the requested and declared
versions agree, that the normalizer is supported and compatible with the tool
ID, and that the snapshot and artifact binding agree on tenant, review run and
head SHA. Any invalid or inconsistent selection throws
`ToolPackRunnerError('invalid')` without calling `execute` or `ingest`.

After validation, the byte limit, frozen admitted snapshot, artifact binding,
receipt, executor input, provenance and ingestion input are all derived from
that captured copy. Accessors that change on later reads, mutations triggered
during changed-file indexing, or overlapping mutations from concurrent calls
cannot cause validation, execution and ingestion to observe different tool
versions, normalizers, or binding identifiers.

Report copying, sandbox approval, cache behavior, public types and error
categories are unchanged. Trusted authorization of packs, configurations,
snapshots and live sandbox execution remain outside this runner.
