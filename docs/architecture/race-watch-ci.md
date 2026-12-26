# RaceWatch CI evidence assessment

The RaceWatch manifest already declares the Go race detector, ThreadSanitizer,
Loom and jcstress as customer CI sources. Upload admission binds authorized
uploads to installation, repository and head SHA; check annotations have a
separate scoped reconciliation boundary. Neither a manifest identifier nor a
SARIF annotation establishes that a race was reproduced.

`assessRaceWatchEvidence` is an offline assessment seam. Its caller must supply
an authorized, complete and current snapshot of normalized observations, including
independently trusted execution verification, confirmation that its outcome supports
the finding (for example, a jcstress forbidden outcome), and correlation to the
precise finding fingerprint and head SHA. A clean run does not support promotion.
Uploaded text, a tool name, path overlap, and check status alone do not establish
these facts. It rejects mismatched scope, only promotes matching
observations, and never lowers an existing level. An incomplete view does not
promote and reports availability as unknown. An empty complete view reports no
RaceWatch observations for both card and summary; static CI annotations may
still exist outside this view.

No production adapter currently constructs these trusted observations or wires
this assessment to RaceWatch cards, summaries or persisted findings. Existing
SARIF/check-annotation normalization produces static-tool evidence. The runtime
must establish trusted producer identity, precise finding correlation and
execution and outcome attestation, take a consistent snapshot, and apply the
returned result at the appropriate authorization and publication boundaries before this can
fulfil the end-to-end CI evidence criteria. GitHub and customer CI behaviour
remain unverified offline.
