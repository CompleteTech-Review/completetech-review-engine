# TestPilot shard completion order replay

The offline `testpilot-shard-completion-order.test.ts` suite checks that TestPilot's existing shard projections describe the same evidence for a given received shard subset regardless of arrival order. Its inline inventory has two tests with one missing shard each and one complete test. Reports overlap on covered lines and include explicit zero-hit lines plus lines absent from instrumentation.

For every subset of the two missing reports, the suite checks the baseline and each arrival prefix against a separate per-line contributor inventory. It compares contributor identities and execution IDs, completeness, missing shard identities, per-file and global coverage counts, and the `composeTestpilotReportShards`, joint coverage, and shard confidence classifications. The complete inventory is replayed in both orders and must converge. Replaying an identical shard is deduplicated. One late report has no new hits but completes its test, upgrading confidence for an earlier hit without changing the covered line count.

This is an offline regression test of the existing projections. It changes no production projection and does not establish live report provenance or GitHub behavior.
