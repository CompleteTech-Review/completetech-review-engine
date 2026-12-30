# ModelGuard CI evidence assessment

The ModelGuard manifest already declares promptfoo, DeepEval and garak at Tier 1.
`assessModelGuardCi` projects a trusted normalized snapshot offline. It accepts
Tier 1 or 2 observations from those tools, compares installation, repository and
full head SHA, and only promotes a finding for an explicitly correlated reproduced
observation. A verified test supports `test_reproduced`; a verified runtime
observation supports `runtime_verified`. Existing stronger evidence is retained.
Evidence references are opaque nonblank strings up to 200 characters:
whitespace-only values are rejected, the length limit applies to the supplied
string, and distinct padded and unpadded references are preserved verbatim and
deduplicated only on exact match.
The returned card and summary distinguish an empty complete snapshot from an
incomplete one. Tier 2 acceptance is an input capability, not a change to the
manifest's Tier 1 declarations or an authorization to run a tool.

The caller must independently authorize the review scope, verify tool execution,
tier, outcome and finding association, and establish snapshot completeness. A
matching ID, failed check, alert or uploaded claim alone is not proof. This pure
function does not authenticate, ingest, store, fetch or publish evidence, run
customer tools or use customer keys. Check annotations are static evidence.

The companion Action maintainers and engine owners must connect authenticated
uploads, existing alerts and check runs, trusted correlation and actual card and
summary rendering. The existing upload endpoint accepts SARIF only; its current
head authority, storage race and provisioning prerequisites are described in
[upload admission](upload-admission.md) and [evidence uploads](evidence-uploads.md).
Live customer CI and GitHub verification require authorized access and customer keys.
