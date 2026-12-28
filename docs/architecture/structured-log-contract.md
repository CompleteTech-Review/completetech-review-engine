# Structured log contract comparison

`validateStructuredLogContract` compares caller-normalized event declarations with a
caller-supplied versioned contract, offline. Each event has a static type identifier,
a repository-relative source path and positive line, and a complete list of fields.
Contracts list event types and fields with primitive `string`, `number` or `boolean`
types, required status and nullability. Fields carry either a known primitive or null,
or an explicit unknown marker for a dynamic value. Optional absence is accepted;
unknown values are reported separately from proven type mismatches. Unknown event
types do not imply field-level findings. Extra fields are reported. Duplicate event
types, contract fields or event fields are rejected instead of silently merged.

Diagnostics are sorted by path, line, event, field and code and contain identifiers
and locations only; values are never returned or included in errors. Identifiers and
locations can themselves be sensitive and the caller must ensure they are suitable
for reporting. The result identifies the contract and validator versions and a
`static_tool` evidence ceiling, not an attestation that a tool ran. Provenance is
external to report data: the caller must authorize and bind the contract, complete
field inventories, source locations and execution to the reviewed snapshot before
using any result as evidence. Inputs are assumed to be inert decoded data, not
untrusted accessor-bearing objects; this is not a parser or security boundary.

At most 1,000 contract event types and 1,000 observed events are accepted, with
10,000 total field declarations across both. At most 20,000 diagnostics are
returned; exceeding that limit throws a generic error instead of returning a partial
report. Identifiers are ASCII and at most 128
characters; paths are relative, bounded to 512 characters and cannot traverse a
parent directory. Known strings are bounded to 100,000 characters and numbers must
be finite. Invalid or excessive input throws a generic error. No files are read,
values logged, sources fetched, external tools run or live systems monitored.

The existing SignalWatch manifest declares the baseline and the review contract
sets a static-tool ceiling without CI; neither establishes that this helper runs.
The tool-pack and runtime owners must integrate and pin a sandbox baseline, bind
provenance, and cover promtool before the broader issue can be demonstrated. CI
ingestion, manifest changes, runtime telemetry, schema fetching and owner decisions
are outside this component. No tests, drills or load tests are claimed as evidence
of the reviewed system.
