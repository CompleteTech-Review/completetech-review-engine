# ScaleArchitect CI evidence assessment

The ScaleArchitect manifest already declares k6 stress, Toxiproxy and broker
diagnostics at Tier 1. The evidence runtime has report normalization and upload
admission building blocks. Check-run annotation reconciliation attributes static
results, but annotations alone cannot establish a reproduced test or runtime
observation. See [upload admission](upload-admission.md),
[evidence uploads](evidence-uploads.md), and
[check annotations](check-annotation-reconciliation.md).

`assessScaleArchitectEvidence` assesses an already normalized, trusted snapshot
for one finding. It checks installation, repository and head consistency, accepts
Tier 1 or 2 records for the three declared tools, and raises a baseline only for
an associated reproduced result with a consistent test or runtime source and
level. It returns matching references and text for a card and summary. Evidence
references are opaque nonblank strings up to 200 characters: whitespace-only
values are rejected, the length limit applies to the supplied string, and
distinct padded and unpadded references are preserved verbatim and deduplicated
only on exact match. An empty
complete snapshot says no CI evidence is available; an empty incomplete one says
availability is unknown. Other incomplete snapshots describe received evidence
and state that the snapshot is incomplete. Passed and inconclusive results do not
prove a finding.

This is an offline projection, not an ingestion or publication boundary. The
caller must authorize the installation and repository, establish the current head,
verify CI origin, execution, source, tier and tool provenance, and independently
associate each result with the finding. A report's claimed finding ID is not proof.
The caller must establish completeness and rebuild the snapshot when it changes.
The current admission mechanism needs an external authority to maintain current
head and revocation; a matching SHA supplied by a report is not sufficient.

Engine and Action maintainers must integrate trusted adapters for these native
reports and existing alerts or check runs, authoritative finding association,
current-head and revocation checks, and the card and summary publication path.
They must test authorization and failures end to end in customer CI. No customer
CI, GitHub access, live execution or publication is demonstrated here. Tier 2
acceptance in this helper does not add tools to the manifest's empty Tier 2 list.
