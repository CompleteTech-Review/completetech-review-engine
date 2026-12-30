# DataGuard CI evidence assessment

The DataGuard manifest already declares temporary database migration, EXPLAIN and
pgTAP as enhanced tools. Existing normalizers and upload admission provide building
blocks, but do not connect these reports to DataGuard findings. Check annotations
alone support static evidence. See [upload admission](upload-admission.md),
[evidence uploads](evidence-uploads.md) and
[check annotation reconciliation](check-annotation-reconciliation.md).

`assessDataGuardEvidence` is an offline, opt-in assessment over a caller-supplied
normalized snapshot. The caller must independently authorize the installation and
repository, confirm the current review head, tool identity and execution, and
establish that each reproduced result actually matches the finding. An ID in an
untrusted report is not proof of that association. The helper checks scope and
head consistency, accepts the three database tools at their declared Tier 1, and
raises the baseline only for matching reproduced evidence. Each report must carry
a trusted `test` or `runtime` source and its corresponding evidence level. Plain
EXPLAIN plan tests use `test_reproduced`; `runtime_verified` requires an actual
runtime observation from EXPLAIN, independently verified by the caller. It returns
references and text for a card and summary. Evidence references are opaque
nonblank strings up to 200 characters: whitespace-only values are rejected, the
length limit applies to the supplied string, and distinct padded and unpadded
references are preserved verbatim and deduplicated only on exact match. An empty complete snapshot says no CI evidence is available;
an incomplete snapshot describes evidence already received, or says availability
is unknown if none has arrived, and identifies the snapshot as incomplete. Passing
and inconclusive results do not prove a finding. The returned text is not wired into publication.

The caller owns completeness and freshness; this helper cannot validate them.
The API accepts SARIF only, and no trusted DataGuard result adapter, finding
association authority, current-head consumption check, review integration, or
card/summary publication path is supplied here. The engine and Action maintainers
must build and integrate those boundaries before using this component for live
reviews. They must verify authorization, failures and revocation end to end with
customer CI; synthetic inputs do not prove execution or live access.
