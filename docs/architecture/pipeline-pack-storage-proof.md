# PipelineGuard pack storage proof

`packages/evidence/test/pipeline-pack-storage.test.ts` exercises
`runPipelinePackReports` with actionlint, zizmor and Hadolint through the real
`createEvidenceRuntime` ingestion path. Local in-memory metadata and immutable
object stores, plus AES-GCM envelope wrapping, follow the unit-only harness
pattern in `packages/evidence/test/runtime.test.ts`.

The successful roundtrip supplies synthetic SARIF from a recording executor,
then reads all three artifacts through the runtime download API. It verifies
distinct artifact identities, the fixture's exact pinned versions
(`actionlint` 1.7.7, `zizmor` 1.12.1 and `hadolint` 2.12.0), per-tool
configuration references, snapshot receipts, encrypted object bytes, and
normalized `static_tool` findings. Each finding points to line 5 of
`Dockerfile`, within the admitted changed range of lines 4–6.

A failure case changes the actionlint pin under its existing artifact identity
to exercise the storage conflict, returns malformed SARIF for zizmor under a
new identity, and replays the valid Hadolint artifact. It checks that the
conflicting actionlint object remains unchanged, malformed zizmor cannot be
downloaded, and the successful Hadolint receipt remains attributable.

This proves offline composition, normalization and encrypted storage behavior
with synthetic inputs. It does not run scanner binaries, establish that these
versions are approved production pins, validate native scanner output
conversion, or test deployed metadata, object storage, key management,
orchestration, sandbox isolation, or Actions run history. Those require the
respective integration owners and live environments.
