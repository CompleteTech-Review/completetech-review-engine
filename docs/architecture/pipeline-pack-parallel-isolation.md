# Pipeline pack parallel request isolation

`packages/evidence/test/pipeline-pack-parallel-isolation.test.ts` exercises two
overlapping `runPipelinePackReports` calls using the same three pinned tools and
different admitted snapshots, changed-file inventories, configuration references
and artifact IDs. Deferred local execution and ingestion ports let the fixture
finish the second call's reports before the first call's reports, then complete
ingestion in a separately controlled order. The returned outcomes still follow
each request's tool selection order.

For every successful result, the fixture checks that the receipt, normalized
finding location and stored-artifact binding correspond to the originating call
and tool. One tool's ingestion failure in the first call yields only that tool's
failure; the same tool succeeds in the overlapping second call. A concurrent
request with an invalid changed-line inventory returns per-tool invalid outcomes
without dispatching tools or changing the valid request's snapshots, artifacts
or findings.

This establishes request isolation at the pack adapter boundary using synthetic
reports and injected local ports. It exercises input capture, per-tool result
association and stable outcome ordering; it does not establish that production
ports provide the same isolation, nor does it change cache policy, sandbox
invocation, tool versions or production integration.
