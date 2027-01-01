# Protobuf JSON contract corpus v1

The synthetic fixture `packages/evidence/test/fixtures/evaluation/protobuf-json-contract-corpus-v1/corpus.json`
replays paired, caller-normalized descriptors through `diffProtobufJsonNameChanges`
and `diffProtobufFieldCardinality`. Its seeded case retains a field number while
changing the effective JSON spelling and changing repeated cardinality to
singular. A second case supplies an explicit `json_name` override that preserves
the effective spelling. Another gives two messages the same field number to
check message qualification. Removed-field and restored-descriptor cases are
clean controls for these retained-field comparators.

Expected labels were written into the fixture independently of replay output.
Observations are matched one to one by fully qualified message, field number and
diagnostic kind; each match also asserts both before and after source references.
The five cases produced 4 true positives, 0 extras and 0 misses. Precision is
4/4 (1.00) and recall is 4/4 (1.00). Three clean controls produced no labeled
observations. The replay perturbs one label and verifies that it yields one
extra and one miss.

From the repository root, with Node 24 and dependencies installed, rerun with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/protobuf-json-contract-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This is a measurement of two deterministic helpers on five synthetic normalized
descriptor pairs. The helpers do not extract or authenticate descriptors, and
changed effective JSON spelling alone does not establish binary incompatibility.
The result does not measure model quality, the complete ReleaseGuard agent,
production schemas or release outcomes. It sets no per-agent floor or CI gate;
those owner decisions and evaluation against the companion repository remain
open.
