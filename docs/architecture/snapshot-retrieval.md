# Snapshot retrieval boundary

Issue #890 audits the currently available model-facing surface and adds a small
standalone reader. The provider port in `packages/core/src/provider.ts` supports
text messages and structured output, but has no tool-call request or response.
The Anthropic and OpenAI provider profiles reject unsupported tool content; the
OpenAI-compatible codec also rejects tool declarations and calls. The existing
provider adapter tests exercise these rejections. The fixture review gateway sends
file content as text, not as executable tool instructions. Mandatory tool statuses
in review decisions are evidence inputs, not model-callable tools. Snapshot capture,
evidence storage, provider transports and publication have network or write authority,
but are trusted application services, not exposed by this reader. This audit is of
the current source, not a guarantee about future integrations.

The opt-in specialist stage (`packages/model-registry/src/specialist-stage.ts`)
consumes admitted shared PR context bound to the tenant, run and head, checks its
format, byte budget and hash, and sends the encoded context as user text in a
structured findings request. The opt-in router stage (`router-stage.ts`) sends a
bounded routing prompt with the floor, classification areas, depth limits and
eligible agents, requesting a structured proposal. The trusted router validates
and evaluates that proposal against the routing floor, then writes and verifies the
receipt; the model does not write it. Both stages invoke the model registry runtime,
which authorizes the selection and passes an admitted text and structured-output
request to the provider adapter. Neither stage exposes model-callable tools or
connects the new reader. Runtime integration remains work for the owning team.

`createSnapshotRetrieval` is an offline building block. A trusted caller supplies
files from one already-authorized snapshot; the function copies paths and contents,
limits the input to 4096 files and 4 MiB of UTF-8 paths and contents, rejects duplicate
and non-canonical paths, and exposes only `list` and exact-path `read`. Missing or
invalid paths return no content. It imports no runtime services and performs no
filesystem, network, credential or publication operations. The accompanying tests
exercise permitted reads, denied paths, mutation isolation, repeated reads, bounds,
and representative filesystem and network entry points. These checks and the
source audit do not prove the behavior of arbitrary callers or modified runtimes.

The caller must authenticate and authorize the tenant and run, verify the snapshot
binding and ensure the input is complete and trustworthy as a JavaScript data
structure. This reader does not authenticate, load snapshots, sandbox hostile
JavaScript objects, prevent untrusted text from influencing a model, or sanitize
published output. It is not connected to an agent or provider. The agent runtime
and tool-call contract (#789 and related provider work) must bind an authorized
snapshot and enforce these properties before any model can use retrieval; the
owning team must test that integration and its authorization boundaries. Until
then, the end-to-end acceptance criteria for model-facing retrieval remain open.
