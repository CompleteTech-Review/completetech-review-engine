# Turn context replay lineage

`apps/worker/test/turn-context-replay-lineage.test.ts` verifies offline that the
`encodedContext` UTF-8 bytes delivered to a synthetic executor through
`createModelNodeDispatcher` match the recorded context chain on resumed execution.

## What the test covers

The test uses `createModelNodeDispatcher` with a local byte comparison fixture
modeled on the contract in [derived-context-chain-readback.md](derived-context-chain-readback.md).
It does not import private database modules, access a database, or make network calls.

- **Multibyte continued transcript replay:** Runs `turn1` (fresh), `turn2`
  (continued), and `turn3` (continued) with multibyte UTF-8 text, captures the
  exact `encodedContext` bytes sent to the executor, records them in the local
  fixture, restores `turn1` and `turn2` into a fresh dispatcher, replays `turn3`,
  and checks byte-for-byte equality against the same root, parent sequence, and
  commit SHA.
- **Fresh turn after prior work:** Runs a fresh `after` turn depending on `turn3`,
  confirms its captured `encodedContext` bytes exclude prior transcript content,
  replays it in the fresh dispatcher, and verifies it directly under the root.
- **Tampered lineage rejection:** Confirms that swapping two ancestors, flipping a
  single byte in a predecessor's multibyte UTF-8 context, or substituting a
  different head commit SHA fails with the generic error
  `Derived context chain readback unavailable` without leaking snapshot IDs,
  digests, or context bytes.

## Checking supplied lineage vs. choosing a trusted storage source

Checking supplied lineage and choosing a trusted storage source are distinct
responsibilities:

- **Checking supplied lineage** verifies internal consistency among the caller's
  inputs: each node's `encodedBytes` hash to the recorded SHA-256 digest, the
  ordered `parentId` sequence starts at the supplied `rootId`, and every snapshot
  shares the same tenant, run, commit SHA, and capture identity.
- **Choosing a trusted storage source** establishes that `rootId`, the recorded
  digest rows, and the retained encoded bytes actually come from an authorized,
  untampered store for the tenant and run.

A local fixture or readback check cannot prove provenance, authenticate the root
snapshot, or establish that a predecessor emitted a given transcript. Choosing and
authorizing the durable storage source, retaining encrypted derived bytes, and
wiring live PostgreSQL readback into worker execution remain open for the runtime
owner under #443 and #445.
