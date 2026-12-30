# Ruff tool-pack handoff replay

`ruff-pack-replay.test.ts` connects the existing tool-pack runner to the
Ruff-specific SARIF change normalizer. A synthetic, version-pinned `ruff`
declaration selects the SARIF normalizer. A recording executor returns one
fixed SARIF byte sequence, and a recording ingestion port receives the actual
payload built by `runToolPackReport`. The test passes that payload's bytes and
trusted provenance to `normalizeRuffChangeEvidence` with the admitted changed
lines associated with the current review run.

The successful replay checks the pack receipt, artifact binding and head,
snapshot, `ruff` version provenance, Tier 0, and `static_tool` source and
evidence level. Its diagnostic spans lines 10–20. A change at line 15 matches
the diagnostic even though the test is exercising a range, while replaying the
same report bytes for a second head with a change at line 25 classifies it as
`changed_file`. A declaration/request version mismatch is rejected before the
executor or ingestion port is called. A structurally invalid SARIF report from
the executor causes normalization to fail, so the runner does not return
successful evidence.

The executor is an in-process recorder returning synthetic bytes; it does not
launch Ruff or a sandbox. The request's admitted snapshot, binding, and
changed-line ranges are local fixtures, and the ingestion port records and
normalizes the runner payload rather than persisting evidence through the
production runtime. This demonstrates the handoff and classification behavior
offline. It does not prove a production manifest, scanner installation,
admission authority, durable storage, or sandbox execution. Those integrations
remain open for the evidence and CleanCode owners.
