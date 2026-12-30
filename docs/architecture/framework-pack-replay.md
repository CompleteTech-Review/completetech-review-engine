# Framework pack replay

`packages/evidence/test/framework-pack-replay.test.ts` exercises the offline
handoff from `selectFrameworkLintRules` through `runToolPackReport` to
`projectFrameworkLintEvidence`. The fixture gives platform and repository
inventories the same opaque configuration reference, with different exact rule
IDs. A synthetic fork selects the platform entry, while a same-repository
snapshot selects the repository entry. Both executions return the same ESLint
JSON bytes through recording ports; the test checks that each projection admits
only its selected diagnostic and attributes it to the supplied changed line.
The report also contains a fatal parse error, which remains present in both
results. Each successful replay checks the tool version, configuration reference
and admitted snapshot on the runner receipt.

Unavailable inventory and an execution namespace mismatch stop after selection
and before either recorded execution or ingestion is called.

The test supplies its facts independently: repository IDs, platform and
repository configuration references, inventory rule IDs, execution namespace
and reference, ESLint report bytes, changed-file lines, tool pack/version,
artifact binding and admitted snapshot. These are synthetic inputs. In
particular, the fixture does not establish that a real execution occurred or
that the inventory, repository identity, configuration reference, changed lines
or snapshot were authorized or attested by production systems.

This proves the in-process offline wiring and the behaviors of the existing
selection, runner and projector implementations under those supplied facts. It
does not add a runtime integration or execution policy, install ESLint, or
verify a live sandbox or evidence store. Production authorization and trusted
input provenance remain open to their owners.
